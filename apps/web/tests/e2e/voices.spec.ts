import { expect, test, type Page } from "@playwright/test";
import { SESSION_KEY } from "../../src/mocks/keys";

/**
 * The voice-selector states, and the cost estimate — the figure a person reads
 * before spending money. The catalog and the estimate arithmetic are unit
 * tested in `packages/shared/src/voices/`; these cover the flow.
 *
 * Two notes on what is NOT here, both deliberate:
 *
 *  - **MSW endpoints cannot be stubbed with `page.route`.** The service worker
 *    answers before the request reaches the network, so Playwright's
 *    interception never sees it. Error paths therefore have to be provoked
 *    through real inputs the handler rejects — which is what "text containing
 *    invalid characters" does for the estimate's failure branch.
 *  - **The empty-catalog state has no end-to-end coverage.** The language select
 *    offers only languages the catalog covers, and nothing else sets the filter,
 *    so the branch is currently unreachable through the UI. It is kept because
 *    `USER_FLOWS.md` §8 requires it and it becomes reachable as soon as a
 *    document's own language seeds the filter. `voicesFor("xx-XX")` is unit
 *    tested; the rendering is not, and claiming otherwise would be worse than
 *    saying so.
 */

const openEditor = async (page: Page) => {
  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, "boyan"] as const,
  );
  await page.goto("/new", { waitUntil: "networkidle" });
  await expect(
    page.getByRole("heading", { name: "New reading", level: 1 }),
  ).toBeVisible();
};

test("a voice can be chosen, and the choice is remembered", async ({
  page,
}) => {
  // D004 asks for the choice to be remembered. It is a device preference, so it
  // survives a reload without following the account.
  await openEditor(page);

  await page.getByRole("radio", { name: /Matthew/ }).check();
  await expect(page.getByRole("radio", { name: /Matthew/ })).toBeChecked();

  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByRole("radio", { name: /Matthew/ })).toBeChecked();
});

test("filtering by language narrows the voices", async ({ page }) => {
  await openEditor(page);

  await page.getByLabel("Language").selectOption("ja-JP");
  await expect(page.getByRole("radio", { name: /Mizuki/ })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Joanna/ })).toHaveCount(0);
});

test("a remembered voice missing from the catalog asks for a new choice", async ({
  page,
}) => {
  // A voice retired by the provider, or written by an earlier build. The panel
  // used to claim a voice was chosen — no radio checked, every estimate 422 —
  // with nothing telling the user to pick again.
  await page.addInitScript(
    ([sessionKey, identity, voiceKey]) => {
      window.localStorage.setItem(sessionKey, identity);
      window.localStorage.setItem(voiceKey, "VoiceThatNoLongerExists");
    },
    [SESSION_KEY, "boyan", "readalong:pref:last-voice"] as const,
  );

  await page.goto("/new", { waitUntil: "networkidle" });
  await page.getByLabel("Text").fill("Some text to price.");

  await expect(
    page.getByText(/The voice you used last is not in this list/),
  ).toBeVisible();
  await expect(page.getByText("Billed characters")).toHaveCount(0);
});

test("filtering away the chosen voice stops pricing it", async ({ page }) => {
  // Pick Mizuki, filter to English: no radio is checked, so the panel must not
  // keep reporting Mizuki's cost as though a voice were still selected.
  await openEditor(page);
  await page.getByLabel("Text").fill("Some text to price.");
  await page.getByLabel("Language").selectOption("ja-JP");
  await page.getByRole("radio", { name: /Mizuki/ }).check();
  await expect(page.getByText("Billed characters")).toBeVisible();

  await page.getByLabel("Language").selectOption("en-US");

  await expect(page.getByText("Billed characters")).toHaveCount(0);
  await expect(
    page.getByText(/The voice you used last is not in this list/),
  ).toBeVisible();
});

test("text containing invalid characters is not priced at zero", async ({
  page,
}) => {
  // The bug: a normalization failure substituted a count of zero, so the panel
  // reported "$0.0000, affordable" for text the create endpoint then refuses.
  // A free estimate for work that cannot happen is the most misleading answer
  // available.
  await openEditor(page);
  await page.getByRole("radio", { name: /Joanna/ }).check();
  await page.getByLabel("Text").evaluate(
    (node, value) => {
      const textarea = node as HTMLTextAreaElement;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      setter?.call(textarea, value);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    },
    `${"a".repeat(500)}\u0000`,
  );

  await expect(page.getByText("The cost could not be estimated")).toBeVisible();
  await expect(page.getByText("$0.0000")).toHaveCount(0);
});

test("previews are unavailable and say why, rather than looking broken", async ({
  page,
}) => {
  // D004 asks for static previews; none exist, because Gate 1 forbids calling
  // Polly and a locally generated stand-in would misrepresent the voice being
  // chosen. The button is present and disabled with an explanation, which is
  // the state USER_FLOWS §8 calls for.
  await openEditor(page);

  const preview = page.getByRole("button", { name: /No sample of Joanna yet/ });
  await expect(preview).toBeVisible();
  await expect(preview).toBeDisabled();

  await expect(
    page.getByText(/has not been checked against the account/),
  ).toBeVisible();
});

test("the estimate appears once there is text and a voice", async ({
  page,
}) => {
  await openEditor(page);

  // Neither yet.
  await expect(
    page.getByText(/Add some text to see what a recording/),
  ).toBeVisible();

  await page.getByLabel("Text").fill("a".repeat(1000));
  // No voice to choose: the panel selects the first one so a first-time reader
  // gets a price without having to form an opinion first.
  await page.getByRole("radio", { name: /Joanna/ }).check();

  await expect(page.getByText("Billed characters")).toBeVisible();
  await expect(page.getByText(/1,000 × 2 stages/)).toBeVisible();
  // 1000 characters × 4 microdollars × 2 stages = 8000 µ$ = $0.0080.
  //
  // Twice: once in the panel's reserved row, once on the Generate button. The
  // button states the price because it is the control that spends it, and a
  // primary action that costs money without saying how much is the thing that
  // arrangement exists to avoid.
  await expect(page.getByText("$0.0080")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "Generate for $0.0080" }),
  ).toBeVisible();
});

test("the estimate explains that the text is billed twice", async ({
  page,
}) => {
  // The most surprising thing about the cost model. Left unexplained, the
  // figure simply looks twice as large as expected.
  await openEditor(page);
  await page.getByLabel("Text").fill("Some text to read aloud.");
  await page.getByRole("radio", { name: /Joanna/ }).check();

  await expect(
    page.getByText(/Audio and word timings are billed separately/),
  ).toBeVisible();
  await expect(
    page.getByText(/reservation of the worst case, not a quote/),
  ).toBeVisible();
});

test("text too long for the provider is refused for length, not budget", async ({
  page,
}, testInfo) => {
  // No amount of allowance makes it synthesizable in one piece, so advising
  // "free up budget" would send the user to do something that cannot help.
  testInfo.skip(
    testInfo.project.name !== "chromium",
    "tap actionability on a 100k-character page; the rule under test is viewport-independent",
  );
  await openEditor(page);

  await page.getByRole("radio", { name: /Joanna/ }).check();
  await page.getByLabel("Text").evaluate((node, value) => {
    const textarea = node as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }, "a".repeat(100_001));

  await expect(page.getByText("Too long for one recording")).toBeVisible();
  await expect(page.getByText(/Split it into sections/)).toBeVisible();
});

test("the estimate asks nothing until there is text", async ({ page }) => {
  // The estimate endpoint is on the paid path's preview, and an empty editor
  // cannot produce an answer. The voice half of this used to be the other gate;
  // the panel now selects one by default, so text is what remains.
  const estimateCalls: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/v1/generations/estimate")) {
      estimateCalls.push(request.url());
    }
  });

  await openEditor(page);
  await expect(page.getByRole("radio", { name: /Joanna/ })).toBeChecked();
  await page.waitForTimeout(500);

  // A voice but no text: still nothing asked.
  expect(estimateCalls).toEqual([]);

  await page.getByLabel("Text").fill("Text with a voice already chosen.");
  await expect(page.getByText("Billed characters")).toBeVisible();
  expect(estimateCalls.length).toBeGreaterThan(0);
});
