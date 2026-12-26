import { expect, test, type Page } from "@playwright/test";
import { SESSION_KEY } from "../../src/mocks/keys";
import { closeReaderOptions, openReaderOptions } from "./reader-options";

/**
 * The reader, against the one recording that has real matching audio.
 *
 * These tests play the committed fixture through a real media element. The
 * Playwright config passes `--autoplay-policy=no-user-gesture-required` and
 * `--mute-audio` so that `play()` cannot reject for gesture reasons and the run
 * stays silent; every assertion below reads `currentTime`, which muting does not
 * affect.
 *
 * The highlight is read back out of `CSS.highlights`, not out of the DOM, for
 * the same reason it is painted there: there is no element to assert against.
 * `range.toString()` gives the text under the highlight, which is the only thing
 * worth checking — that the word being painted is the word being spoken.
 */

const FIXTURE_VERSION = "ver_reading_along";

const signIn = (page: Page) =>
  page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, "boyan"] as const,
  );

/** The text currently under a highlight, or null. */
const highlighted = (page: Page, name: string) =>
  page.evaluate((highlightName) => {
    const registry = (CSS as unknown as { highlights?: Map<string, unknown> })
      .highlights;
    const highlight = registry?.get(highlightName) as
      Iterable<Range> | undefined;
    if (highlight === undefined) return null;
    const ranges = [...highlight];
    return ranges.length === 0 ? null : ranges[0].toString();
  }, name);

const openFixture = async (page: Page) => {
  await signIn(page);
  await page.goto(`/read/${FIXTURE_VERSION}`);
  await expect(
    page.getByRole("heading", { name: "Reading Along", level: 1 }),
  ).toBeVisible();
  // The marks arrive on a second request; the word count appears when they are
  // compiled, which is the signal that the engine has something to paint.
  await expect(page.getByText(/181 words timed/)).toBeVisible();
  // And the audio metadata, which is a much larger request. Until it lands the
  // Position slider's `max` is 1, so the browser's range sanitiser clamps any
  // `fill()` to the start — a seek test would then compare the first word with
  // itself and fail for a reason that is not about seeking.
  await expect(page.getByText("1:34")).toBeVisible();
};

test("the fixture opens with its own text and its timings", async ({
  page,
}) => {
  await openFixture(page);

  await expect(page.getByText(/The audio is the clock/)).toBeVisible();
  // Labelled, always. §1 requires simulated or locally produced output to say
  // so; a reader judging synchronization should know what spoke the words.
  //
  // The badge is now the whole of that label. The paragraph that used to sit
  // beside it explained the prototype's one hand-made fixture, and since M06
  // every recording is locally produced — so it was a standing essay above
  // somebody's own document, not a caveat about this one.
  await expect(page.getByText("LOCAL FIXTURE")).toBeVisible();
});

test("playing moves the word highlight onto the words being spoken", async ({
  page,
}) => {
  // The whole product in one test. If this passes, the byte-offset mapping, the
  // typed arrays, the binary search and the painter all agree with the audio.
  await openFixture(page);

  // Already on the first word before anything is pressed, because its mark is
  // at time zero and the position is zero. A reader that showed nothing until
  // playback started would be hiding the answer to "where am I".
  expect(await highlighted(page, "readalong-word")).toBe("Reading");

  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();

  // It advances on its own: the clock drives it, nothing else is touched.
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 15_000 })
    .not.toBe("Reading");

  const word = await highlighted(page, "readalong-word");
  expect(word).not.toBeNull();
  // Whatever it is, it is a word from this text — not a fragment, and not
  // punctuation, which is what an off-by-one mapping produces.
  await expect(page.getByText(word!, { exact: false }).first()).toBeVisible();
});

test("the highlight holds exactly one range, however long it plays", async ({
  page,
}) => {
  // A `Highlight` is a *set* of ranges. Adding to it without replacing it
  // accumulates every word the reader has passed, so the document gradually
  // highlights itself entirely — which looks like a styling bug and is a
  // lifetime bug.
  await openFixture(page);
  await page.getByRole("button", { name: "Play" }).click();
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 10_000 })
    .not.toBe("Reading");

  const counts = await page.evaluate(() => {
    const registry = (CSS as unknown as { highlights?: Map<string, unknown> })
      .highlights;
    const count = (name: string) =>
      [...((registry?.get(name) as Iterable<Range> | undefined) ?? [])].length;
    return {
      word: count("readalong-word"),
      sentence: count("readalong-sentence"),
    };
  });
  expect(counts).toEqual({ word: 1, sentence: 1 });
});

test("the sentence highlight contains the word highlight", async ({ page }) => {
  // Two independent searches over two tracks. They have to agree, or the
  // reader shows a word highlighted outside the sentence it is in — which is
  // what a shared tie-breaking mistake looks like.
  await openFixture(page);

  await page.getByRole("button", { name: "Play" }).click();
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 10_000 })
    .not.toBeNull();

  const [word, sentence] = await Promise.all([
    highlighted(page, "readalong-word"),
    highlighted(page, "readalong-sentence"),
  ]);
  expect(sentence).not.toBeNull();
  expect(sentence!).toContain(word!);
});

test("seeking repaints immediately, without waiting for a frame", async ({
  page,
}) => {
  // Paused, so no animation frame is scheduled. A reader that only repaints
  // inside the loop would show the old word until play resumed.
  await openFixture(page);

  await page.getByLabel("Position").fill("45000");
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 5_000 })
    .not.toBeNull();

  const atFortyFive = await highlighted(page, "readalong-word");
  await page.getByLabel("Position").fill("1000");
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 5_000 })
    .not.toBe(atFortyFive);
});

test("turning the word highlight off clears it and leaves the sentence", async ({
  page,
}) => {
  await openFixture(page);
  await page.getByLabel("Position").fill("20000");
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 5_000 })
    .not.toBeNull();

  await openReaderOptions(page);
  await page.getByLabel("Highlight the word").uncheck();
  await closeReaderOptions(page);
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 5_000 })
    .toBeNull();
  // The two are independent controls, and turning one off must not take the
  // other with it.
  expect(await highlighted(page, "readalong-sentence")).not.toBeNull();
});

test("the next-sentence control moves a whole sentence", async ({ page }) => {
  await openFixture(page);
  await page.getByLabel("Position").fill("0");
  await expect
    .poll(() => highlighted(page, "readalong-sentence"), { timeout: 5_000 })
    .not.toBeNull();

  const first = await highlighted(page, "readalong-sentence");
  await page.getByRole("button", { name: "Next sentence" }).click();
  await expect
    .poll(() => highlighted(page, "readalong-sentence"), { timeout: 5_000 })
    .not.toBe(first);
});

test("a simulated recording says it has nothing to play", async ({ page }) => {
  // §1 forbids attaching mismatching audio to arbitrary text as if it were real
  // synthesis, so every other version in the prototype has no assets at all.
  // Saying so is the required state — a reader that played *something* would
  // look like it worked.
  await signIn(page);
  await page.goto("/read/ver_spanish_lucia");

  await expect(page.getByText("This recording was simulated")).toBeVisible();
  // The transport is present, so this reader is laid out like every other one,
  // and inert, so it cannot look like it plays. The invariant is unchanged and
  // is the second assertion: there is no audio element to play.
  await expect(page.getByRole("button", { name: "Play" })).toBeDisabled();
  await expect(page.getByLabel("Position")).toBeDisabled();
  await expect(page.getByTestId("reader-audio")).toHaveCount(0);
});

test("an outdated recording admits the text is not what it says", async ({
  page,
}) => {
  // D011 keeps the real snapshot from M05; phase 1 stores none, so this screen
  // cannot show the recorded text and must not claim to. The first version of
  // this said "This is the text as it was recorded" over the document's
  // *current* text — exactly the impression that makes correct synchronization
  // look broken.
  await signIn(page);
  await page.goto("/read/ver_release_amy");

  await expect(page.getByText("EARLIER TEXT")).toBeVisible();
  await expect(
    page.getByText("The words below are not the words this recording says"),
  ).toBeVisible();
  await expect(page.getByText(/stores no old snapshots/)).toBeVisible();
});

test("the reader has no sidebar", async ({ page }) => {
  // D016: reading is the one task the navigation competes with. The route group
  // exists for this and nothing else, so it is worth one assertion.
  await openFixture(page);
  await expect(page.getByRole("navigation", { name: "Workspace" })).toHaveCount(
    0,
  );
});

test("changing a highlight toggle mid-playback does not freeze the loop", async ({
  page,
}) => {
  // The animation frame used to be owned by the same effect as the media
  // listeners, and that effect depended on a callback rebuilt whenever the
  // marks or the toggles changed. Its cleanup stopped the loop; the new effect
  // body had no reason to start one. So anything changing during playback killed
  // the highlight for good — pressing Play before the marks arrived did it too.
  await openFixture(page);

  await page.getByRole("button", { name: "Play" }).click();
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 10_000 })
    .not.toBe("Reading");

  await openReaderOptions(page);
  await page.getByLabel("Highlight the sentence").uncheck();
  await closeReaderOptions(page);
  const afterToggle = await highlighted(page, "readalong-word");

  // Still advancing, on its own, after the thing it paints was rebuilt.
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 15_000 })
    .not.toBe(afterToggle);
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
});

test("previous sentence restarts the current one before leaving it", async ({
  page,
}) => {
  // What every music player's "previous" does, and what a reader who missed a
  // line means by it. An earlier version always stepped back one, so the
  // sentence just missed was the one sentence it skipped.
  await openFixture(page);

  await page.getByLabel("Position").fill("0");
  await page.getByRole("button", { name: "Next sentence" }).click();
  await expect
    .poll(() => highlighted(page, "readalong-sentence"), { timeout: 5_000 })
    .not.toBeNull();

  const second = await highlighted(page, "readalong-sentence");
  // Move well into it, then ask to go back.
  const start = await page.getByLabel("Position").inputValue();
  await page.getByLabel("Position").fill(String(Number(start) + 2_000));

  // The premise, asserted rather than assumed: still inside the same sentence.
  // Without this the test passes either way — if two seconds crossed into the
  // next sentence, "step back one" would land back on this one by accident, and
  // the restart it is meant to check would go untested. It did, until this line.
  await expect
    .poll(() => highlighted(page, "readalong-sentence"), { timeout: 5_000 })
    .toBe(second);

  await page.getByRole("button", { name: "Previous sentence" }).click();

  // Same sentence, from its beginning.
  await expect
    .poll(() => highlighted(page, "readalong-sentence"), { timeout: 5_000 })
    .toBe(second);
  expect(Number(await page.getByLabel("Position").inputValue())).toBe(
    Number(start),
  );

  // A second press leaves it.
  await page.getByRole("button", { name: "Previous sentence" }).click();
  await expect
    .poll(() => highlighted(page, "readalong-sentence"), { timeout: 5_000 })
    .not.toBe(second);
});

test("where you got to is remembered and offered back", async ({ page }) => {
  // §5: local device progress, scoped by account and version, no cross-device
  // sync. Told rather than done silently — a recording that opens 40 seconds in
  // with no explanation reads as a broken seek.
  await openFixture(page);
  await page.getByLabel("Position").fill("40000");
  // Leaving by a link rather than `page.goto`, which is how a reader leaves.
  //
  // This exercises the `pagehide` listener, not the effect cleanup: crossing
  // from the `(reader)` group to `(workspace)` turns out to be a document
  // navigation, so `pagehide` fires either way. Removing the cleanup's own
  // `save()` leaves this green. The cleanup is kept anyway — a client-side
  // navigation that stays inside one layout fires no `pagehide`, and there is
  // no such route today — but nothing here proves it, and saying otherwise
  // would be the kind of comment this project keeps having to correct.
  await page.getByRole("link", { name: "Back to the document" }).click();
  await expect(
    page.getByRole("heading", { name: "Reading Along", level: 1 }),
  ).toBeVisible();

  await page.goto(`/read/${FIXTURE_VERSION}`);
  await expect(page.getByText("Picked up where you left off")).toBeVisible();
  await expect(page.getByText(/Resumed at 0:40/)).toBeVisible();
  expect(
    Number(await page.getByLabel("Position").inputValue()),
  ).toBeGreaterThan(35_000);

  // And it can be refused.
  await page.getByRole("button", { name: "Start from the beginning" }).click();
  expect(Number(await page.getByLabel("Position").inputValue())).toBe(0);
  await expect(page.getByText("Picked up where you left off")).toHaveCount(0);
});

test("a recording played to the end opens at the beginning next time", async ({
  page,
}) => {
  // Resuming four seconds from the end gives the reader a few words and then
  // silence, so finishing clears the position rather than storing it.
  await openFixture(page);
  await page.getByLabel("Position").fill("93000");
  await page.getByRole("link", { name: "Back to the document" }).click();
  await expect(
    page.getByRole("heading", { name: "Reading Along", level: 1 }),
  ).toBeVisible();

  await page.goto(`/read/${FIXTURE_VERSION}`);
  await expect(page.getByText("Picked up where you left off")).toHaveCount(0);
  expect(Number(await page.getByLabel("Position").inputValue())).toBe(0);
});

test("reading preferences survive a reload", async ({ page }) => {
  // Device-scoped and unversioned, like the library view: how large the text is
  // describes the screen in front of it, not the person signed in.
  await openFixture(page);

  await openReaderOptions(page);
  await page.getByLabel("Serif").check();
  await page.getByLabel("Text size").selectOption("24");
  await page.getByLabel("Line length").selectOption("960");
  await page.getByLabel("Highlight the sentence").uncheck();

  await page.reload();
  await expect(page.getByText(/181 words timed/)).toBeVisible();

  await openReaderOptions(page);
  await expect(page.getByLabel("Serif")).toBeChecked();
  await expect(page.getByLabel("Text size")).toHaveValue("24");
  await expect(page.getByLabel("Line length")).toHaveValue("960");
  await expect(page.getByLabel("Highlight the sentence")).not.toBeChecked();
  expect(await highlighted(page, "readalong-sentence")).toBeNull();
});

test("scrolling hands control back to the reader, and a seek takes it again", async ({
  page,
}) => {
  // §5: auto-follow "suspends on manual scroll/selection, jump explicitly
  // resumes". A control that has quietly stopped working is worse than one that
  // says why, so the suspension is stated.
  await openFixture(page);
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();

  await page.mouse.wheel(0, 400);
  await expect(page.getByText("Scrolling is yours for now")).toBeVisible();

  // An explicit jump is the reader saying where they want to be, which is the
  // same thing auto-follow is for.
  await page.getByRole("button", { name: "Next sentence" }).click();
  await expect(page.getByText("Scrolling is yours for now")).toHaveCount(0);
});

test("auto-follow can be turned off and stays off", async ({ page }) => {
  await openFixture(page);
  await openReaderOptions(page);
  await page.getByLabel("Scroll to keep up").uncheck();
  await page.reload();
  await expect(page.getByText(/181 words timed/)).toBeVisible();
  await openReaderOptions(page);
  await expect(page.getByLabel("Scroll to keep up")).not.toBeChecked();
  await closeReaderOptions(page);

  // With it off, scrolling raises no notice: there is nothing to suspend.
  await page.getByRole("button", { name: "Play" }).click();
  await page.mouse.wheel(0, 400);
  await expect(page.getByText("Scrolling is yours for now")).toHaveCount(0);
});

test("auto-follow's own scrolling does not suspend auto-follow", async ({
  page,
}) => {
  // The guard that makes this work is a timestamp, not a boolean: smooth
  // scrolling emits `scroll` events for several hundred milliseconds after the
  // call, and a boolean cleared on the first of them reads the second as the
  // reader taking over. Without the guard the reader scrolls once, suspends
  // itself, and never follows again.
  //
  // A short viewport so the active sentence leaves the comfortable band within
  // seconds rather than within a minute — this is about the scroll, not about
  // how long the fixture is.
  await page.setViewportSize({ width: 900, height: 400 });
  await openFixture(page);

  await page.getByRole("button", { name: "Play" }).click();
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 15_000 })
    .not.toBe("Reading");

  // Long enough for several sentence changes, and so for several auto-scrolls.
  await expect
    .poll(() => page.evaluate(() => window.scrollY), { timeout: 20_000 })
    .toBeGreaterThan(0);

  await expect(page.getByText("Scrolling is yours for now")).toHaveCount(0);
});

test("a first listen is never told it is resuming", async ({ page }) => {
  // The resume notice was derived from a live subscription that this screen's
  // own ten-second save fed back into: eleven seconds into a first listen the
  // reader was told "picked up where you left off — resumed at 0:10", with a
  // button offering to send them back to the start of something they had never
  // left. A notice about a previous visit has to come from a value a previous
  // visit wrote.
  await openFixture(page);
  await expect(page.getByText("Picked up where you left off")).toHaveCount(0);

  await page.getByRole("button", { name: "Play" }).click();
  // Past the save interval, and then some.
  await expect
    .poll(() => page.getByLabel("Position").inputValue(), { timeout: 30_000 })
    .not.toBe("0");
  await page.waitForFunction(
    () => {
      const slider = document.querySelector<HTMLInputElement>(
        'input[aria-label="Position"]',
      );
      return Number(slider?.value ?? 0) > 13_000;
    },
    undefined,
    { timeout: 30_000 },
  );

  await expect(page.getByText("Picked up where you left off")).toHaveCount(0);
});

test("a scroll made with following switched off does not resurface", async ({
  page,
}) => {
  // Suspension used to be recorded regardless of the preference and never
  // cleared when it was switched back on, so a scroll made while the feature was
  // off waited to announce itself the moment it was switched on.
  await openFixture(page);
  await openReaderOptions(page);
  await page.getByLabel("Scroll to keep up").uncheck();
  // Closed before touching the document: the panel is modal, so Play and the
  // wheel would land on its overlay.
  await closeReaderOptions(page);

  await page.getByRole("button", { name: "Play" }).click();
  await page.mouse.wheel(0, 400);
  await expect(page.getByText("Scrolling is yours for now")).toHaveCount(0);

  await openReaderOptions(page);
  await page.getByLabel("Scroll to keep up").check();
  await expect(page.getByText("Scrolling is yours for now")).toHaveCount(0);
});

test("switching following off and on again clears a suspension", async ({
  page,
}) => {
  // The case the suspend-time guard cannot cover: the suspension here was
  // recorded legitimately, while following was on. Carrying it across the toggle
  // meant the feature came back already broken, and ticking the box did nothing
  // visible. Two mechanisms guard this pair — refusing to record a suspension
  // while off, and clearing one when the reader asks for following again — and
  // only this test distinguishes the second.
  await openFixture(page);
  await page.getByRole("button", { name: "Play" }).click();
  await page.mouse.wheel(0, 400);
  await expect(page.getByText("Scrolling is yours for now")).toBeVisible();

  await openReaderOptions(page);
  await page.getByLabel("Scroll to keep up").uncheck();
  await expect(page.getByText("Scrolling is yours for now")).toHaveCount(0);
  await page.getByLabel("Scroll to keep up").check();
  await expect(page.getByText("Scrolling is yours for now")).toHaveCount(0);
});

test("resetting all local data forgets where you got to", async ({
  page,
}, testInfo) => {
  testInfo.skip(
    testInfo.project.name !== "chromium",
    "the reset control sits behind the mobile sheet navigation; the rule under test is which keys `resetStore` covers, which is viewport-independent",
  );
  // The progress keys are exempt from the stale-version sweep so a version bump
  // does not throw away a reading position. That exemption also quietly
  // exempted them from the reset, so "Reset all local data" left every position
  // behind — one predicate answering two different questions.
  await openFixture(page);
  await page.getByLabel("Position").fill("40000");
  await page.getByRole("link", { name: "Back to the document" }).click();
  await expect(
    page.getByRole("heading", { name: "Reading Along", level: 1 }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Switch identity" }).click();
  await page.getByRole("button", { name: "Reset all local data" }).click();

  await page.goto(`/read/${FIXTURE_VERSION}`);
  await expect(page.getByText(/181 words timed/)).toBeVisible();
  await expect(page.getByText("Picked up where you left off")).toHaveCount(0);
  expect(Number(await page.getByLabel("Position").inputValue())).toBe(0);
});

test("a recording with no audio is not told it is resuming", async ({
  page,
}) => {
  // `resumePosition` accepts any position when the duration is 0, so a slow
  // connection does not lose the resume — which makes it the wrong thing to
  // render from. A version with no audio never reports a duration at all, so
  // the notice sat beside "this recording was simulated" offering to restart
  // something that cannot play, and the button was a no-op because there is no
  // media element to seek.
  await signIn(page);

  // Give that version a saved position directly: there is no way to create one
  // through the UI, because there is nothing to play.
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "readalong:progress:user_mock_boyan:ver_spanish_lucia",
      JSON.stringify({
        positionMs: 40_000,
        durationMs: 564_000,
        updatedAt: "2026-12-16T21:00:00.000Z",
      }),
    );
  });

  await page.goto("/read/ver_spanish_lucia");
  await expect(page.getByText("This recording was simulated")).toBeVisible();
  await expect(page.getByText("Picked up where you left off")).toHaveCount(0);
});

test("scrolling before playback does not switch following off", async ({
  page,
}) => {
  // The banner said "the page has stopped following the audio" about audio that
  // had never started, and follow then stayed off for the whole session unless
  // the reader noticed the notice and pressed the button in it.
  await openFixture(page);

  await page.mouse.wheel(0, 400);
  await expect(page.getByText("Scrolling is yours for now")).toHaveCount(0);

  // And following still works once playback begins.
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(page.getByText("Scrolling is yours for now")).toHaveCount(0);
});

test("following again catches up within the same sentence", async ({
  page,
}) => {
  // `followedSentenceRef` is only written inside the follow gate, so resuming
  // inside the sentence that was active at suspension left the page exactly
  // where the reader had scrolled it until the next sentence boundary —
  // "Follow again" clearing the banner and doing nothing visible.
  await page.setViewportSize({ width: 900, height: 500 });
  await openFixture(page);

  await page.getByRole("button", { name: "Play" }).click();
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 15_000 })
    .not.toBe("Reading");

  // Scroll somewhere the active sentence is not, and stop following.
  //
  // Retried, because a wheel inside the two-second self-scroll window is
  // ignored on purpose — see `isSelfScroll`. That is the documented cost of
  // claiming a window rather than guessing when an animation ended, and "scroll
  // again and it takes" is what a reader experiences.
  await expect(async () => {
    await page.mouse.wheel(0, 1200);
    await expect(page.getByText("Scrolling is yours for now")).toBeVisible({
      timeout: 1_000,
    });
  }).toPass({ timeout: 20_000 });
  const scrolledTo = await page.evaluate(() => window.scrollY);

  await page.getByRole("button", { name: "Follow again" }).click();
  await expect(page.getByText("Scrolling is yours for now")).toHaveCount(0);

  // The page comes back to the audio rather than waiting for a sentence change.
  await expect
    .poll(() => page.evaluate(() => window.scrollY), { timeout: 6_000 })
    .not.toBe(scrolledTo);
});

test("the options trigger stays reachable at the foot of the document", async ({
  page,
}) => {
  // The whole point of the panel. Downloads and preferences were two sections
  // below the text, so changing the text size meant scrolling past the entire
  // document and scrolling back. A trigger that scrolled away with the header
  // would have moved the same fault one screen along.
  await openFixture(page);

  const trigger = page.getByRole("button", {
    name: "Downloads and reading preferences",
  });
  // Neither section is in the page any more.
  await expect(page.getByLabel("Highlight the word")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Everything (.zip)" }),
  ).toHaveCount(0);

  await page.mouse.wheel(0, 20_000);
  await expect(trigger).toBeInViewport();

  await trigger.click();
  await expect(page.getByLabel("Highlight the word")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Everything (.zip)" }),
  ).toBeVisible();
});
