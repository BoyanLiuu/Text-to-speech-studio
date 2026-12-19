import { expect, test, type Page } from "@playwright/test";
import { SESSION_KEY, storeKey } from "../../src/mocks/keys";

/**
 * The library states USER_FLOWS.md §8 requires: empty, search-no-results,
 * loading/error, and outdated version. Deletion-pending belongs to the document
 * detail screen in slice 5.
 *
 * The query semantics themselves — filters, sorts, the id tie-break — are unit
 * tested in `packages/shared/src/library/query.test.ts`, where every case is
 * cheap. What these cover is the flow: that the URL carries the view, that
 * paging works, and that the two empty states give different advice.
 */

const signInAs = (page: Page, identityKey: "boyan" | "reader") =>
  page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, identityKey] as const,
  );

/**
 * Wait for the list to show the data it was asked for.
 *
 * The view keeps the previous page visible while the next one loads — that is
 * deliberate, so paging does not blank the list and jump the scroll — which
 * means reading rows straight after an action reads the *old* ones. The list
 * container carries `aria-busy` while it is showing stale data, so this is the
 * signal rather than a sleep.
 */
const settled = async (page: Page) => {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
};

const openLibrary = async (page: Page, search = "") => {
  await signInAs(page, "boyan");
  await page.goto(`/library${search}`, { waitUntil: "networkidle" });
  await expect(
    page.getByRole("heading", { name: "Library", level: 1 }),
  ).toBeVisible();
};

test("lists a page of documents and pages through the rest", async ({
  page,
}) => {
  await openLibrary(page);

  // Default page size is 20, and the fixtures hold more than that.
  await expect(page.getByText(/Page 1 of [2-9]/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Previous" })).toBeDisabled();

  await settled(page);
  // Compared by href, because that carries the document id. Titles are not
  // unique — two fixtures shared one, which read as an overlap when it was a
  // duplicate name.
  const firstPage = await page
    .locator("ul li a")
    .evaluateAll((links) =>
      links.map((link) => (link as HTMLAnchorElement).pathname),
    );
  expect(firstPage.length).toBe(20);

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText(/Page 2 of/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Previous" })).toBeEnabled();
  await settled(page);

  const secondPage = await page
    .locator("ul li a")
    .evaluateAll((links) =>
      links.map((link) => (link as HTMLAnchorElement).pathname),
    );
  // No document appears on both pages — the id tie-break in action, and the
  // fixtures include two documents sharing an `updatedAt` precisely to provoke
  // the overlap this guards against.
  const overlap = firstPage.filter((path) => secondPage.includes(path));
  expect(overlap, `appeared on both pages: ${overlap.join(", ")}`).toEqual([]);
});

test("the URL carries the view, so it can be shared and reversed", async ({
  page,
}) => {
  // ARCHITECTURE §6 puts filter state in the URL. The behaviour that buys: a
  // filtered view survives a reload, and the back button undoes one filter
  // rather than leaving the page.
  await openLibrary(page);

  await page.getByRole("button", { name: /^en-US/ }).click();
  await expect(page).toHaveURL(/language=en-US/);
  await settled(page);

  const filteredCount = await page.locator("ul li a").count();
  await page.reload({ waitUntil: "networkidle" });
  await expect(page).toHaveURL(/language=en-US/);
  await settled(page);
  await expect(page.locator("ul li a")).toHaveCount(filteredCount);

  await page.goBack({ waitUntil: "networkidle" });
  await expect(page).toHaveURL(/\/library$/);
});

test("an unfiltered library has a clean URL", async ({ page }) => {
  // Only non-default values are written, so the parsed query and the URL cannot
  // drift into two spellings of the same view.
  await openLibrary(page);
  await expect(page).toHaveURL(/\/library$/);
});

test("search is debounced and narrows the list", async ({ page }) => {
  await openLibrary(page);

  await page.getByLabel("Search titles").fill("grammar");
  await expect(page).toHaveURL(/q=grammar/);
  await settled(page);

  const titles = await page.locator("ul li a").allInnerTexts();
  expect(titles.length).toBeGreaterThan(0);
  titles.forEach((title) => expect(title.toLowerCase()).toContain("grammar"));
});

test("search ignores accents", async ({ page }) => {
  // The library is multilingual by design, so requiring the accent to be typed
  // would make search useless for exactly the audience this is built for.
  await openLibrary(page);

  await page.getByLabel("Search titles").fill("resume");
  await expect(page).toHaveURL(/q=resume/);
  await expect(page.getByText("Résumé des chapitres")).toBeVisible();
});

test("no matches is a different state from no documents", async ({ page }) => {
  // Telling somebody with forty documents to "create your first" is the version
  // that reads as a bug, which is what `unfilteredTotal` exists to prevent.
  await openLibrary(page);
  await page.getByLabel("Search titles").fill("zzzz-no-such-title");

  await expect(page.getByText("Nothing matches these filters")).toBeVisible();
  await expect(page.getByText("No documents yet")).toHaveCount(0);

  await page.getByRole("button", { name: "Clear filters" }).first().click();
  await expect(page.getByText("Nothing matches these filters")).toHaveCount(0);
  await expect(page).toHaveURL(/\/library$/);
});

test("a genuinely empty library gets the create prompt, not the no-matches one", async ({
  page,
}) => {
  // The unfiltered empty branch, which had no coverage at all — the test that
  // claimed to cover it never filtered anything and asserted the opposite
  // (that a document was visible), and described `reader` as non-allowlisted
  // when it is allowlisted. With these fixtures no identity reaches this state
  // by navigation: the one account with no documents is blocked by the access
  // gate, so the records are emptied directly.
  await signInAs(page, "reader");
  // Keys derived rather than spelled out — literals stopped matching the moment
  // the record version was bumped, and the test then seeded nothing.
  await page.addInitScript(
    ([seededKey, documentsKey]) => {
      // Seeded sentinel plus an empty collection: the repository re-seeds only
      // when it has never seeded, so this is an account that has deleted
      // everything rather than a new one.
      window.localStorage.setItem(seededKey, JSON.stringify([true]));
      window.localStorage.setItem(documentsKey, JSON.stringify([]));
    },
    [
      storeKey("user_mock_reader", "seeded"),
      storeKey("user_mock_reader", "documents"),
    ] as const,
  );

  await page.goto("/library", { waitUntil: "networkidle" });
  await settled(page);

  await expect(page.getByText("No documents yet")).toBeVisible();
  await expect(page.getByText("Nothing matches these filters")).toHaveCount(0);
  await expect(page.getByText(/0 of 0 documents/)).toBeVisible();
});

test("an offset past the end offers a way back, not an empty library", async ({
  page,
}) => {
  // Reachable from a bookmarked link, or by switching identity while on page
  // two. The old behaviour rendered the unfiltered "No documents yet" with the
  // pagination nav hidden — so the header read "1 of 1 document" while the body
  // said there were none, and there was no Previous button to recover with.
  await openLibrary(page, "?offset=200");
  await settled(page);

  await expect(page.getByText("You are past the last page")).toBeVisible();
  await expect(page.getByText("No documents yet")).toHaveCount(0);

  await page.getByRole("button", { name: "Back to the first page" }).click();
  await settled(page);
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByText(/Page 1 of/)).toBeVisible();
});

test("Back restores a search term instead of being undone by the debounce", async ({
  page,
}) => {
  // The mirror was one-way: Back restored `?q=…`, the input still held the
  // newer text, and 300 ms later the debounce wrote the input's value back over
  // the URL. Back appeared not to work for the filter people use most.
  await openLibrary(page);

  await page.getByLabel("Search titles").fill("grammar");
  await expect(page).toHaveURL(/q=grammar/);
  await settled(page);

  await page.getByRole("button", { name: "Favourites", exact: false }).click();
  await expect(page).toHaveURL(/favorite=true/);

  await page.getByLabel("Search titles").fill("");
  await expect(page).not.toHaveURL(/q=/);
  await settled(page);

  await page.goBack({ waitUntil: "networkidle" });

  // The URL comes back, the box agrees with it, and it stays that way well past
  // the 300 ms debounce.
  await expect(page).toHaveURL(/q=grammar/);
  await expect(page.getByLabel("Search titles")).toHaveValue("grammar");
  await page.waitForTimeout(600);
  await expect(page).toHaveURL(/q=grammar/);
  await expect(page.getByLabel("Search titles")).toHaveValue("grammar");
});

test("filters compose, and narrow rather than widen", async ({ page }) => {
  // Adding a second filter has to make the result smaller. Tags were the pair
  // this used to check; with them gone, language and favourites are the two
  // that can be held at once.
  await openLibrary(page);

  await page.getByRole("button", { name: /^en-US/ }).click();
  await settled(page);
  const languageOnly = await page.locator("ul li a").count();
  expect(languageOnly).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Favourites", exact: false }).click();
  await expect(page).toHaveURL(/language=en-US/);
  await expect(page).toHaveURL(/favorite=true/);
  await settled(page);

  const both = await page.locator("ul li a").count();
  expect(both).toBeLessThan(languageOnly);
  expect(both).toBeGreaterThan(0);
});

test("a recording whose text was edited is marked as such", async ({
  page,
}) => {
  // The "outdated version" state. The recording still plays against its own
  // snapshot; what changed is that it no longer matches the current text.
  await openLibrary(page, "?status=outdated");

  await expect(page.getByText("Text edited since").first()).toBeVisible();
  const count = await page.locator("ul li a").count();
  expect(count).toBeGreaterThan(0);
});

test("changing a filter returns to the first page", async ({ page }) => {
  // Staying on page three of a view that now has one page shows an empty list,
  // which reads as "no results" when the real answer is "you are past the end".
  await openLibrary(page);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page).toHaveURL(/offset=20/);

  await page.getByRole("button", { name: /^en-US/ }).click();
  await expect(page).not.toHaveURL(/offset=/);
  await expect(page.getByText(/Page 1 of/)).toBeVisible();
});

test("the grid view is a device preference, not part of the shared view", async ({
  page,
}) => {
  // Sharing a filtered link should not impose the sender's choice of layout, so
  // the view mode deliberately stays out of the URL.
  await openLibrary(page);

  await page.getByRole("button", { name: "Grid view" }).click();
  await expect(page.getByRole("button", { name: "Grid view" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page).toHaveURL(/\/library$/);

  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByRole("button", { name: "Grid view" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});
