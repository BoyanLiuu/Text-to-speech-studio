import { expect, test, type Page } from "@playwright/test";
import { SESSION_KEY } from "../../src/mocks/keys";
import { openReaderOptions } from "./reader-options";

/**
 * The performance claims the reader makes about itself, measured.
 *
 * M07 asks to "profile reader and export", and FEATURE_ARCHITECTURE §5 states the
 * property that profiling is supposed to confirm: **zero playback-driven document
 * renders**. Everything in `highlight-painter.ts` exists for it, and until now
 * nothing checked it — the existing reader suite proves the right word is
 * highlighted, which stays true in the implementation §5 forbids.
 *
 * These are assertions, not benchmarks. A number measured on this machine says
 * nothing about anyone else's, so what is pinned here is structural: whether the
 * document is touched at all, and whether the work stops when the reader leaves.
 * The timings printed alongside are context for a human, not thresholds.
 *
 * Scale is the honest caveat. The fixture is 181 timed words and §5's ceiling is
 * 100,000 characters, so "no mutations" is proven at a size where mutations would
 * be survivable anyway. It holds at any size for a structural reason — nothing
 * about the active word is a prop — but this suite measures the structure, not
 * the ceiling.
 */

const FIXTURE_VERSION = "ver_reading_along";

const signIn = (page: Page) =>
  page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, "boyan"] as const,
  );

const openFixture = async (page: Page) => {
  await signIn(page);
  await page.goto(`/read/${FIXTURE_VERSION}`);
  await expect(
    page.getByRole("heading", { name: "Reading Along", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText(/181 words timed/)).toBeVisible();
  await expect(page.getByText("1:34")).toBeVisible();
};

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

const registeredHighlights = (page: Page) =>
  page.evaluate(() => {
    const registry = (CSS as unknown as { highlights?: Map<string, unknown> })
      .highlights;
    if (registry === undefined) return [];
    return [...registry.keys()].filter((key) => key.startsWith("readalong-"));
  });

test("playback paints without touching the document", async ({ page }) => {
  await openFixture(page);

  /**
   * A `MutationObserver` over the paragraphs, installed before playback.
   *
   * The property §5 wants is "the document mounts once and is never touched
   * again", and a mutation record is the only direct evidence of that: if React
   * reconciled a paragraph to wrap the active word, or if the painter fell back
   * to inserting elements, it shows up here as `childList` or `characterData`.
   * Counting React renders instead would mean instrumenting the component, which
   * changes the thing being measured.
   *
   * Observing the parent of the paragraphs rather than the whole page on
   * purpose: the player chrome above it DOES re-render per word — the time
   * readout and the position slider are supposed to move — and §5 never claimed
   * otherwise. Scoping the observer is what separates the claim from the noise.
   *
   * What this does NOT catch, stated because the test name reads broader than it
   * is: a React re-render that produces identical output mutates nothing, so a
   * `memo` that quietly stopped holding would pass here. What it catches is the
   * implementation §5 names and rejects — wrapping the active word in an element
   * — because that cannot be done without touching the DOM.
   */
  await page.evaluate(() => {
    const first = document.querySelector("[data-paragraph-index='0']");
    const container = first?.parentElement;
    if (container === null || container === undefined) {
      throw new Error("no paragraphs to observe");
    }
    const records: string[] = [];
    (window as unknown as { __mutations: string[] }).__mutations = records;
    new MutationObserver((entries) => {
      for (const entry of entries) records.push(entry.type);
    }).observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
  });

  const before = await highlighted(page, "readalong-word");
  await page.getByRole("button", { name: "Play" }).click();

  // Several words, not one: a single step could be painted by any
  // implementation, and the one §5 rejects only shows its cost once the
  // highlight keeps moving.
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 15_000 })
    .not.toBe(before);
  await page.waitForTimeout(3_000);

  const wordNow = await highlighted(page, "readalong-word");
  expect(wordNow, "the highlight should have moved on").not.toBe(before);

  const mutations = await page.evaluate(
    () => (window as unknown as { __mutations: string[] }).__mutations,
  );
  expect(
    mutations,
    `the document was mutated during playback: ${mutations.slice(0, 5).join(", ")}`,
  ).toHaveLength(0);
});

test("leaving the reader takes its highlights with it", async ({ page }) => {
  await openFixture(page);

  await page.getByRole("button", { name: "Play" }).click();
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 15_000 })
    .not.toBeNull();
  expect(await registeredHighlights(page)).not.toHaveLength(0);

  /**
   * `CSS.highlights` is per-document, not per-component.
   *
   * So a reader that unmounts without clearing leaves ranges registered against
   * a document that no longer contains the nodes they point into. The next page
   * then carries highlights belonging to text that is gone — which is invisible
   * until something else paints, and is exactly the kind of leak a cleanup
   * function is written for and never tested.
   *
   * A client-side navigation, because that is the one that does not reload the
   * document and therefore the one where the registry survives.
   */
  await page.getByRole("link", { name: "Back to the document" }).click();
  // The tab list, not the heading: the document page's heading is the title,
  // which is the same string the reader just showed.
  await expect(page.getByRole("tab", { name: /Recordings/ })).toBeVisible();

  expect(
    await registeredHighlights(page),
    "highlights outlived the reader that painted them",
  ).toHaveLength(0);
});

test("the archive is built off the main thread", async ({ page }) => {
  /**
   * §6 puts the zip in a worker, and the reason is a measurement nobody can take
   * from a test: deflating on the main thread freezes the page for as long as it
   * takes, and on a phone that is seconds. What IS checkable is the structure —
   * whether a worker is created at all — and that is the thing an innocent-
   * looking refactor would remove while every byte-level export test kept
   * passing, because the archive would still be correct.
   *
   * `page.waitForEvent("worker")` rather than a timing assertion. Timing the main
   * thread against this fixture would prove nothing anyway: the archive is about
   * 1.2 MB and finishes in well under a frame's worth of slack either way, so a
   * threshold would pass with the work on the main thread too.
   */
  await signIn(page);
  await page.goto(`/read/${FIXTURE_VERSION}`);
  await expect(page.getByText(/181 words timed/)).toBeVisible();
  await expect(page.getByText("1:34")).toBeVisible();
  await openReaderOptions(page);

  const worker = page.waitForEvent("worker", { timeout: 30_000 });
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Everything (.zip)" }).click();

  // That a worker was created at all is the assertion. Its URL is the bundler's
  // to name — Turbopack serves this one as
  // `turbopack-worker-<hash>.js#params=[...]` — so matching the shape would pin a
  // build-tool detail and break on the next one.
  expect(
    (await worker).url(),
    "the archive was not handed to a worker",
  ).not.toBe("");

  // And it still produced an archive: a worker that spawned and failed would
  // otherwise read as success here.
  expect((await download).suggestedFilename()).toBe("Reading Along.zip");
});
