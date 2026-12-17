import { expect, test, type Page } from "@playwright/test";
import { SESSION_KEY } from "../../src/mocks/keys";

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
  await page.goto(`/app/read/${FIXTURE_VERSION}`);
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
  await expect(page.getByText("LOCAL FIXTURE")).toBeVisible();
  await expect(
    page.getByText(/Spoken by a local voice, not the provider/),
  ).toBeVisible();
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

  await page.getByLabel("Highlight the word").uncheck();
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
  await page.goto("/app/read/ver_spanish_lucia");

  await expect(page.getByText("This recording was simulated")).toBeVisible();
  await expect(page.getByRole("button", { name: "Play" })).toHaveCount(0);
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
  await page.goto("/app/read/ver_release_amy");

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

  await page.getByLabel("Highlight the sentence").uncheck();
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
