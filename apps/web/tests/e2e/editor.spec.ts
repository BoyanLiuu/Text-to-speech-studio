import { expect, test, type Page } from "@playwright/test";
import { SESSION_KEY, storeKey } from "../../src/mocks/keys";

/**
 * The editor states USER_FLOWS.md §8 requires of this slice: **empty**,
 * **invalid**, **limit reached** and **draft restored**. The remaining two —
 * import warning, unsaved replacement — arrive with the importer in slice 3,
 * because both describe what an import does to text that is already there.
 *
 * Driven through the browser rather than as component tests because the thing
 * under test is the *flow*: type, be refused, fix, save, land on the document.
 * The validation rules themselves are unit-tested in
 * `packages/shared/src/text/validate.test.ts`, where every boundary is cheap.
 */

const signInAs = (page: Page, identityKey: "boyan" | "reader") =>
  page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, identityKey] as const,
  );

const openEditor = async (page: Page) => {
  await signInAs(page, "boyan");
  await page.goto("/new", { waitUntil: "networkidle" });
  await expect(
    page.getByRole("heading", { name: "New reading", level: 1 }),
  ).toBeVisible();
};

test("an empty editor shows no errors until you try to save", async ({
  page,
}) => {
  // The bug: validating from the first render, so a brand-new document opens
  // covered in red. An empty editor is the normal starting state, not a fault,
  // and showing it as one teaches people to ignore the error area.
  await openEditor(page);

  await expect(page.getByText("This cannot be saved yet")).toHaveCount(0);

  await page.getByRole("button", { name: "Save without audio" }).click();

  await expect(page.getByText("This cannot be saved yet")).toBeVisible();
  await expect(page.getByText("Add some text to read.")).toBeVisible();
  await expect(page.getByText("Give the document a title.")).toBeVisible();
});

test("the character count is live, and counts code points not UTF-16 units", async ({
  page,
}) => {
  // One emoji is two UTF-16 units. A counter built on `text.length` reports 2,
  // so a document of emoji is refused at half the real limit.
  await openEditor(page);

  await page.getByLabel("Text").fill("😀😀😀");

  await expect(page.getByText(/^3 \/ 100,000 characters$/)).toBeVisible();
  // Four bytes each in UTF-8, and six UTF-16 units — both surfaced, because
  // the byte count is what provider limits are expressed in.
  await expect(page.getByText(/12 \/ 409,600 bytes/)).toBeVisible();
  await expect(page.getByText(/6 UTF-16 units/)).toBeVisible();
});

test("text over the limit is refused, and says by how much", async ({
  page,
}, testInfo) => {
  // Desktop only, and the reason is worth recording rather than hiding.
  //
  // Under the mobile profile Playwright taps instead of clicking, and the tap
  // on the Save button never satisfies its actionability check on this page —
  // the button is visible, enabled, correctly scrolled into view, not covered
  // by the sticky header, and `document.elementFromPoint` at its centre returns
  // the button itself, yet only `force: true` gets through. The app is fine:
  // a forced tap produces exactly the expected error, and the page scrolls by
  // hand.
  //
  // Rather than `force: true` — which would also mask a genuinely unclickable
  // button — this runs on desktop, because a character limit is arithmetic and
  // has nothing to do with viewport. The mobile project still covers every
  // other editor test, including the ones about layout.
  testInfo.skip(
    testInfo.project.name !== "chromium",
    "tap actionability on a 100k-character page; the rule under test is viewport-independent",
  );

  // "Too long" without a number is not actionable — it is the difference
  // between trimming a sentence and rewriting the document.
  await openEditor(page);

  await page.getByLabel("Title").fill("Oversize");
  // Set through the native setter rather than `fill()`, which took over thirty
  // seconds for a 100 001-character value on the mobile profile. The cost is
  // entirely in the harness: `validateDraft` on 100 000 characters measures at
  // 1.1 ms for ASCII and 1.5 ms for mixed CJK and emoji.
  await page.getByLabel("Text").evaluate((node, value) => {
    const textarea = node as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }, "a".repeat(100_001));

  // Scrolled into view explicitly. Under the mobile profile Playwright taps
  // rather than clicks, and the tap never lands on a button sitting below the
  // fold — the page scrolls perfectly well by hand, so this is the harness and
  // not the layout.
  const save = page.getByRole("button", { name: "Save without audio" });
  await save.scrollIntoViewIfNeeded();
  await save.click();

  await expect(page.getByText(/100,001 characters is over the/)).toBeVisible();
  await expect(page).toHaveURL(/\/new$/);
});

test("invalid characters are refused and located", async ({ page }) => {
  // A lone surrogate — a copy cut through an emoji. `TextEncoder` would
  // silently replace it with U+FFFD, so the document would be synthesized with
  // a replacement character in it rather than refused.
  await openEditor(page);

  await page.getByLabel("Title").fill("Damaged");
  await page.getByLabel("Text").evaluate((node, value) => {
    const textarea = node as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }, "broken \uD83D here");

  await page.getByRole("button", { name: "Save without audio" }).click();

  await expect(page.getByText(/cannot be synthesized/)).toBeVisible();
  await expect(
    page.getByText(/Incomplete character at position 7/),
  ).toBeVisible();
});

test("a long unbroken paste does not widen the page", async ({ page }) => {
  // Found while testing the voice panel: a 1 000-character word with no break
  // opportunity — a pasted URL, a base64 blob — made the editor column 8 842 px
  // wide and scrolled the whole document sideways, putting every control in the
  // right-hand panel thousands of pixels off-screen.
  //
  // The cause was a grid item's default `min-width: auto` refusing to shrink
  // below its content, combined with the textarea's `field-sizing: content`.
  // The `lg` template's `minmax(0,1fr)` handled it on a desktop; below that
  // breakpoint the grid had no template, which is exactly where a phone lives.
  await openEditor(page);
  await page.getByLabel("Text").fill("a".repeat(1000));

  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));

  expect(
    overflow.scrollWidth,
    `the document scrolls ${overflow.scrollWidth - overflow.clientWidth}px sideways`,
  ).toBeLessThanOrEqual(overflow.clientWidth);
});

test("a valid document saves and opens its page", async ({ page }) => {
  await openEditor(page);

  await page.getByLabel("Title").fill("Meditations, Book II");
  await page.getByLabel("Text").fill("Begin at once to live.");
  await page.getByRole("button", { name: "Save without audio" }).click();

  // The server assigns the id, so the destination is only knowable afterwards.
  await expect(page).toHaveURL(/\/documents\/doc_[0-9a-f]{8}$/);

  // And it is in the library the next time it is asked for — proving the write
  // reached the store rather than only the response.
  await page.goto("/home", { waitUntil: "networkidle" });
  await expect(page.getByText("Meditations, Book II").first()).toBeVisible();
});

test("an unsaved draft is offered back, and only once", async ({ page }) => {
  // The draft exists so that closing a tab mid-paragraph does not lose the
  // text. It must be *offered*, never restored silently — restoring on top of
  // text someone came here to write is the worse failure.
  await openEditor(page);
  await page.getByLabel("Title").fill("Half-written");
  await page.getByLabel("Text").fill("The opening paragraph");

  // Longer than the 600 ms debounce.
  await page.waitForTimeout(1_000);

  await page.reload({ waitUntil: "networkidle" });

  await expect(page.getByText("Unsaved draft from this device")).toBeVisible();
  await expect(page.getByLabel("Title")).toHaveValue("");

  await page.getByRole("button", { name: "Restore it" }).click();

  await expect(page.getByLabel("Title")).toHaveValue("Half-written");
  await expect(page.getByLabel("Text")).toHaveValue("The opening paragraph");
  await expect(page.getByText("Unsaved draft from this device")).toHaveCount(0);
});

test("saving clears the draft so it is not offered again", async ({ page }) => {
  // The bug: a draft surviving the document it became. It gets offered back on
  // the next visit and overwrites whatever was written since — the editor
  // restoring stale text over new text, helpfully.
  await openEditor(page);
  await page.getByLabel("Title").fill("Saved properly");
  await page.getByLabel("Text").fill("Some text to read aloud.");
  await page.waitForTimeout(1_000);

  await page.getByRole("button", { name: "Save without audio" }).click();
  await expect(page).toHaveURL(/\/documents\//);

  await page.goto("/new", { waitUntil: "networkidle" });
  await expect(page.getByText("Unsaved draft from this device")).toHaveCount(0);
});

test("saving within the debounce window does not resurrect the draft", async ({
  page,
}) => {
  // Saving inside the 600 ms debounce window must still leave no draft behind.
  // The sibling test above waits the debounce out first, so it never exercises
  // this timing at all — and clicking immediately is the normal case.
  //
  // Honest note on coverage: today this passes even with the `savedRef` guard
  // removed, because `router.push` unmounts the editor and the effect cleanup
  // cancels the pending timer before it can fire. The guard is kept as the
  // belt to that braces — slice 5 gives the document page a real query, at
  // which point navigation stops being instant and the cleanup stops winning
  // the race. What this test does assert is the user-visible outcome, which
  // holds either way.
  await openEditor(page);
  await page.getByLabel("Title").fill("Fast saver");
  await page.getByLabel("Text").fill("Typed and saved at once.");

  // No wait — click inside the debounce window on purpose.
  await page.getByRole("button", { name: "Save without audio" }).click();
  await expect(page).toHaveURL(/\/documents\//);

  // Past when the stale timer would have fired.
  await page.waitForTimeout(1_200);
  await page.goto("/new", { waitUntil: "networkidle" });

  await expect(page.getByText("Unsaved draft from this device")).toHaveCount(0);
});

test("an oversize multibyte payload is refused by bytes, not by string length", async ({
  page,
}) => {
  // The editor's own 100 000-character limit means the 1 MB upload ceiling is
  // only reachable by calling the API directly — so that is what this does.
  //
  // The bug: comparing `text.length` (UTF-16 units) against a byte limit.
  // UTF-8 is always at least as long, up to 3× for CJK, so 600 000 Japanese
  // characters are ~1.8 MB of UTF-8 but only 600 000 units — they sailed past
  // the guard and were then fully composed and scanned before coming back as a
  // 422 instead of a 413, which is exactly the work the guard exists to skip.
  await openEditor(page);

  const status = await page.evaluate(async () => {
    const response = await fetch("/api/v1/documents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Oversize",
        // 600 000 CJK characters: under any UTF-16 length limit of 1 048 576,
        // and ~1.8 MB once encoded.
        text: "\u65e5".repeat(600_000),
      }),
    });
    const body: unknown = await response.json();
    return {
      status: response.status,
      code:
        typeof body === "object" && body !== null && "error" in body
          ? (body as { error: { code: string } }).error.code
          : null,
    };
  });

  expect(status).toEqual({ status: 413, code: "PAYLOAD_TOO_LARGE" });
});

test("a draft survives merely visiting the editor", async ({ page }) => {
  // The data-loss bug the clear-on-empty rule introduced: the debounce effect's
  // first run lands ~200 ms after mount, once the session resolves, with both
  // fields still untouched — so simply opening the editor wiped the stored
  // draft. The banner still appeared, because it is computed during render
  // before the effect commits, so Restore worked in that page view and nowhere
  // after it. The earlier tests all clicked Restore in the same page view,
  // which is why none of them noticed.
  await openEditor(page);
  await page.getByLabel("Title").fill("Should survive");
  await page.getByLabel("Text").fill("Still here tomorrow.");
  await page.waitForTimeout(1_000);

  // Visit, wait past the effect's first run, and leave without touching it.
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByText("Unsaved draft from this device")).toBeVisible();
  await page.waitForTimeout(1_000);

  // Second visit: the draft must still be on offer.
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByText("Unsaved draft from this device")).toBeVisible();

  await page.getByRole("button", { name: "Restore it" }).click();
  await expect(page.getByLabel("Text")).toHaveValue("Still here tomorrow.");
});

test("typing does not destroy the draft being offered", async ({ page }) => {
  // The banner used to disappear on the first keystroke, and 600 ms later the
  // debounced write replaced the offered draft with whatever had just been
  // typed — so the recovered text became unreachable without ever having been
  // declined.
  await openEditor(page);
  await page.getByLabel("Title").fill("Original");
  await page.getByLabel("Text").fill("The original paragraph.");
  await page.waitForTimeout(1_000);

  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByText("Unsaved draft from this device")).toBeVisible();

  // Start typing something else, and wait past the debounce.
  await page.getByLabel("Text").fill("x");
  await page.waitForTimeout(1_000);

  // Asserted against storage, not just the banner. `recovered` is memoized, so
  // the banner would keep displaying the original even if the stored draft had
  // been overwritten — the UI alone cannot tell the two apart, and the stored
  // copy is the one that survives a reload.
  const stored = await page.evaluate(
    (key) => window.localStorage.getItem(key),
    // Derived, never spelled out. A literal `readalong:v1:…` silently stopped
    // matching when the record version was bumped, and the test then asserted
    // against a key nothing writes.
    storeKey("user_mock_boyan", "editor-draft"),
  );
  expect(stored).toContain("The original paragraph.");
  expect(stored).not.toContain('"text":"x"');

  await expect(page.getByText("Unsaved draft from this device")).toBeVisible();
  await page.getByRole("button", { name: "Restore it" }).click();
  await expect(page.getByLabel("Text")).toHaveValue("The original paragraph.");
});

test("a save error clears once the text is edited", async ({ page }) => {
  // The bug: `submittedProblems` was set on a failed Save and never reset, so
  // the message outlived the text it described — "Add some text to read."
  // stayed on screen, with `aria-invalid` still true, against a textarea that
  // had since been filled in.
  await openEditor(page);
  await page.getByRole("button", { name: "Save without audio" }).click();
  await expect(page.getByText("Add some text to read.")).toBeVisible();

  await page.getByLabel("Title").fill("Now valid");
  await page.getByLabel("Text").fill("And so is the body.");

  await expect(page.getByText("Add some text to read.")).toHaveCount(0);
  await expect(page.getByLabel("Text")).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );
});

test("emptying the editor clears the draft", async ({ page }) => {
  // The bug: the debounce effect returned early when both fields were empty, so
  // the last written draft stayed on disk. Deleting everything and leaving
  // meant the next visit offered back text the person had deliberately removed.
  await openEditor(page);
  await page.getByLabel("Title").fill("Changed my mind");
  await page.getByLabel("Text").fill("This will be deleted.");
  await page.waitForTimeout(1_000);

  await page.getByLabel("Title").fill("");
  await page.getByLabel("Text").fill("");
  await page.waitForTimeout(1_000);

  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByText("Unsaved draft from this device")).toHaveCount(0);
});

test("a damaged title is named as damaged, not as missing", async ({
  page,
}) => {
  // "Give the document a title" shown against a title box that visibly contains
  // text is a dead end — it is both wrong and unactionable.
  await openEditor(page);

  await page.getByLabel("Title").evaluate((node, value) => {
    const input = node as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, "Smart \u0093quotes\u0094");
  await page.getByLabel("Text").fill("Valid body text.");

  await page.getByRole("button", { name: "Save without audio" }).click();

  await expect(
    page.getByText(
      /The title contains 2 characters that cannot be synthesized/,
    ),
  ).toBeVisible();
  await expect(page.getByText("Give the document a title.")).toHaveCount(0);
});

test("a draft does not cross between identities", async ({ page }) => {
  // Signed in through the real UI, with NO `addInitScript` anywhere in this
  // test. That helper re-runs on every navigation, so a seeded session silently
  // reinstates itself after the switch and the test passes while proving
  // nothing — it caught this file on the first run, having already caught the
  // offline suite during M01. Any test that changes identity mid-flight has to
  // drive the sign-in screen.
  await page.goto("/sign-in");
  await page.getByRole("button", { name: /Boyan Liu/ }).click();
  await expect(
    page.getByRole("heading", { name: "Home", level: 1 }),
  ).toBeVisible();

  await page.goto("/new", { waitUntil: "networkidle" });
  await page.getByLabel("Title").fill("Boyan's draft");
  await page.getByLabel("Text").fill("private half-sentence");
  await page.waitForTimeout(1_000);

  await page.goto("/sign-in");
  await page.getByRole("button", { name: /Second Reader/ }).click();
  await expect(
    page.getByRole("heading", { name: "Home", level: 1 }),
  ).toBeVisible();

  await page.goto("/new", { waitUntil: "networkidle" });
  await expect(page.getByText("Unsaved draft from this device")).toHaveCount(0);
  await expect(page.getByLabel("Text")).toHaveValue("");
});

test("the title fills itself from the text, until you touch it", async ({
  page,
}) => {
  // The title was a required field you had to invent before the app would take
  // your text — friction in the one place there should be none, since a paste
  // usually carries its own name.
  await openEditor(page);

  await page
    .getByLabel("Text")
    .fill("Reading Along\n\nThe audio is the clock.");
  await expect(page.getByLabel("Title")).toHaveValue("Reading Along");

  // Following the text, not fixed at the first keystroke.
  await page.getByLabel("Text").fill("A different opening\n\nBody.");
  await expect(page.getByLabel("Title")).toHaveValue("A different opening");

  // And it stops the moment the reader has an opinion.
  await page.getByLabel("Title").fill("My own name for it");
  await page.getByLabel("Text").fill("Something else entirely\n\nBody.");
  await expect(page.getByLabel("Title")).toHaveValue("My own name for it");
});

test("clearing the text does not clear a title you typed", async ({ page }) => {
  // An empty derivation must not be applied: deleting the text should not also
  // delete the name.
  await openEditor(page);
  await page.getByLabel("Title").fill("Kept");
  await page.getByLabel("Text").fill("Some text");
  await page.getByLabel("Text").fill("");
  await expect(page.getByLabel("Title")).toHaveValue("Kept");
});

test("the generate button names its price before you press it", async ({
  page,
}) => {
  // The paid action is the primary one, so the cost belongs on the control
  // rather than beside it. A primary button that spends money without saying
  // how much is the thing this avoids.
  await openEditor(page);
  await page.getByLabel("Text").fill("A short piece of text to read aloud.");

  await expect(
    page.getByRole("button", { name: /^Generate for \$/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save without audio" }),
  ).toBeVisible();
});

test("generating from the editor saves and starts the job in one press", async ({
  page,
}) => {
  // The whole point of the change: paste, one press, watching it generate —
  // rather than save, navigate, choose the voice again, generate.
  await openEditor(page);
  await page.getByLabel("Text").fill("One press should be enough for this.");
  await expect(
    page.getByRole("button", { name: /^Generate for \$/ }),
  ).toBeVisible();

  await page.getByRole("button", { name: /^Generate for \$/ }).click();

  // Landed on the document, with a job already running against it. Asserted
  // through the API rather than the page: a job that has not finished has no
  // recording yet, so the Recordings tab correctly shows none — which made an
  // assertion there pass or fail on which tab was open rather than on whether
  // anything was generating.
  await expect(page).toHaveURL(/\/documents\/doc_[0-9a-f]{8}$/);
  await expect(
    page.getByRole("heading", { name: "One press should be enough for this." }),
  ).toBeVisible();

  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          const body = (await (
            await fetch("/api/v1/jobs?limit=50")
          ).json()) as {
            items: { documentTitle: string }[];
          };
          return body.items.filter(
            (job) =>
              job.documentTitle === "One press should be enough for this.",
          ).length;
        }),
      { timeout: 15_000 },
    )
    .toBe(1);
});

test("saving without audio leaves the document with no recording", async ({
  page,
}) => {
  // The deferred path stays first-class: text you want to keep and voice later.
  await openEditor(page);
  await page.getByLabel("Text").fill("Saved now, heard another day.");
  await page.getByRole("button", { name: "Save without audio" }).click();

  await expect(page).toHaveURL(/\/documents\/doc_[0-9a-f]{8}$/);
  await expect(page.getByText("No recordings yet")).toBeVisible();

  // And nothing was *started* either. "No recordings yet" is true while a job is
  // still running — a job has no recording until it finishes — so asserting only
  // that would pass even if this button generated, which is the whole thing it
  // must not do.
  const jobs = await page.evaluate(async () => {
    const body = (await (await fetch("/api/v1/jobs?limit=50")).json()) as {
      items: { documentTitle: string }[];
    };
    return body.items.filter(
      (job) => job.documentTitle === "Saved now, heard another day.",
    ).length;
  });
  expect(jobs).toBe(0);
});
