import { expect, test, type Page } from "@playwright/test";
import { SESSION_KEY, storeKey } from "../../src/mocks/keys";

/**
 * The usage page, which D023 scopes to one question: can I generate right now,
 * and if not what do I delete.
 *
 * The figures here have been wrong three separate ways in this project, every
 * time because something was counted from a summary rather than from the records
 * that occupy the space. So these assert that the page agrees with the library
 * and with itself, not merely that it renders.
 */

const signIn = (page: Page) =>
  page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, "boyan"] as const,
  );

const openUsage = async (page: Page) => {
  await signIn(page);
  await page.goto("/usage");
  await expect(
    page.getByRole("heading", { name: "Usage", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Synthesis")).toBeVisible();
};

/**
 * Wait until this owner's fixtures have actually been written.
 *
 * A heading renders before its data arrives, and seeding is guarded by a single
 * sentinel: a test that rewrites the documents collection before `ensureSeeded`
 * has run writes into a gap, and the seed then puts everything back. That is the
 * same race that bit the generation suite, and it shows up as a test that passes
 * alone and fails one run in three.
 */
const seeded = (page: Page) =>
  page.waitForFunction(
    (key) => window.localStorage.getItem(key) !== null,
    storeKey("user_mock_boyan", "seeded"),
  );

/** The storage figure the page reports, in bytes, from the API rather than copy. */
const storageFromApi = (page: Page) =>
  page.evaluate(async () => {
    const body = (await (await fetch("/api/v1/usage/detail")).json()) as {
      summary: { storage: { usedBytes: number } };
      storage: { totalBytes: number; reclaimableBytes: number };
    };
    return body;
  });

test("the four synthesis figures are shown and add up", async ({ page }) => {
  // Consumed plus reserved plus available must not exceed the cap — three
  // numbers that disagree is the failure this page exists to make visible.
  await openUsage(page);

  // Scoped to the definition list: the ledger badges carry the same words in
  // lower case and a bare text match finds both.
  const terms = page.locator("dt");
  await expect(terms.filter({ hasText: "Consumed" })).toHaveCount(1);
  await expect(terms.filter({ hasText: "Reserved" })).toHaveCount(1);
  await expect(terms.filter({ hasText: "Available" })).toHaveCount(1);
  await expect(terms.filter({ hasText: "Generations today" })).toHaveCount(1);

  const figures = await page.evaluate(async () => {
    const body = (await (await fetch("/api/v1/usage/detail")).json()) as {
      summary: {
        synthesis: {
          capMicrodollars: number;
          consumedMicrodollars: number;
          reservedMicrodollars: number;
          availableMicrodollars: number;
        };
      };
    };
    return body.summary.synthesis;
  });

  expect(
    figures.consumedMicrodollars +
      figures.reservedMicrodollars +
      figures.availableMicrodollars,
  ).toBeLessThanOrEqual(figures.capMicrodollars);
});

test("storage sums to the same bytes the summary reports", async ({ page }) => {
  // The breakdown and the headline are derived separately — one from version
  // records per document, one from `deriveUsage`. They have to agree, or the
  // page contradicts itself on the same screen.
  await openUsage(page);
  const body = await storageFromApi(page);
  expect(body.storage.totalBytes).toBe(body.summary.storage.usedBytes);
});

test("the meters are readable by assistive technology", async ({ page }) => {
  // A figure this page exists to communicate has to reach a screen reader. A
  // styled div conveys nothing.
  await openUsage(page);
  const meters = page.getByRole("progressbar");
  await expect(meters).toHaveCount(2);
  await expect(meters.first()).toHaveAttribute("aria-valuetext", /of/);
});

test("the ledger shows an unknown outcome as reserved and nothing else", async ({
  page,
}) => {
  // The seeded fixtures include one unresolved job. Its money is committed,
  // nobody can say whether it was spent, and an entry claiming either would be a
  // guess written into an account.
  await openUsage(page);
  await expect(page.getByText("Recent accounting")).toBeVisible();

  const kinds = await page.evaluate(async () => {
    const body = (await (await fetch("/api/v1/usage/detail")).json()) as {
      ledger: { id: string; kind: string }[];
    };
    return body.ledger
      .filter((entry) => entry.id.startsWith("job_uncertain_essay"))
      .map((entry) => entry.kind);
  });

  expect(kinds).toEqual(["reserved"]);
});

test("recordings whose document is gone are visible and removable", async ({
  page,
}) => {
  // §4: never pretend bytes do not exist. An orphan cannot be reached through
  // the library, so this page is the only place it can be seen or removed.
  await signIn(page);
  await page.goto("/library");
  await seeded(page);

  // Strand a version by removing its document from the store directly — there is
  // no UI path that leaves one behind, which is why the state needs a page.
  await page.evaluate(() => {
    const key = Object.keys(window.localStorage).find((candidate) =>
      candidate.endsWith(":documents"),
    );
    if (key === undefined) throw new Error("no documents collection");
    const documents = JSON.parse(window.localStorage.getItem(key) ?? "[]") as {
      id: string;
    }[];
    window.localStorage.setItem(
      key,
      JSON.stringify(documents.filter((d) => d.id !== "doc_meditations")),
    );
  });

  await page.goto("/usage");
  // The reclaimable notice mentions orphans too, so match the orphan alert's own
  // wording rather than a phrase both carry.
  await expect(page.getByText(/to a document that is gone/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Remove \d+/ })).toBeVisible();
});

test("the page never says nothing is holding space while reporting bytes", async ({
  page,
}) => {
  // Every document gone but orphans remaining. "No recordings are holding
  // space" under an alert reporting megabytes is the self-contradiction this
  // page exists to avoid.
  await signIn(page);
  await page.goto("/library");
  await seeded(page);

  await page.evaluate(() => {
    const key = Object.keys(window.localStorage).find((candidate) =>
      candidate.endsWith(":documents"),
    );
    if (key === undefined) throw new Error("no documents collection");
    window.localStorage.setItem(key, "[]");
  });

  await page.goto("/usage");
  await expect(page.getByText(/to a document that is gone/)).toBeVisible();
  await expect(page.getByText("No recordings are holding space.")).toHaveCount(
    0,
  );
});

test("removing orphaned recordings asks first", async ({ page }) => {
  // They cannot be reached from the library, so this page is the last place
  // they could be recovered from — and every other destructive action in this
  // view asks before acting.
  await signIn(page);
  await page.goto("/library");
  await seeded(page);
  await page.evaluate(() => {
    const key = Object.keys(window.localStorage).find((candidate) =>
      candidate.endsWith(":documents"),
    );
    if (key === undefined) throw new Error("no documents collection");
    window.localStorage.setItem(key, "[]");
  });

  await page.goto("/usage");
  // Wait for the page before fetching through it: the request goes via the MSW
  // service worker, which has not necessarily claimed the document by the time
  // `goto` resolves, and an unclaimed fetch returns the HTML shell.
  await expect(page.getByRole("button", { name: /^Remove \d+/ })).toBeVisible();
  const before = await storageFromApi(page);

  await page.getByRole("button", { name: /^Remove \d+/ }).click();
  // Nothing has gone yet.
  expect((await storageFromApi(page)).storage.totalBytes).toBe(
    before.storage.totalBytes,
  );

  await page.getByRole("button", { name: /Delete \d+ permanently/ }).click();
  await expect
    .poll(async () => (await storageFromApi(page)).storage.totalBytes, {
      timeout: 15_000,
    })
    .toBeLessThan(before.storage.totalBytes);
});

test("the storage list is paged, and the pages hold every document", async ({
  page,
}) => {
  // The list is ordered largest-first, so the answer to "what is taking the
  // space" is near the top — but the tail still has to be reachable, and a page
  // control that drops or repeats a row is worse than no control.
  await openUsage(page);

  const total = (await storageFromApi(page)).storage.documents.length;
  test.skip(total <= 10, "the seeded fixtures fit on one page");

  await expect(
    page.getByRole("navigation", { name: "Storage pages" }),
  ).toBeVisible();
  await expect(
    page.getByText(new RegExp(`of ${total} documents`)),
  ).toBeVisible();

  const first = await page.locator("ul li a").allInnerTexts();
  expect(first.length).toBeLessThanOrEqual(10);

  await expect(page.getByRole("button", { name: "Previous" })).toBeDisabled();
  await page.getByRole("button", { name: "Next" }).click();

  const second = await page.locator("ul li a").allInnerTexts();
  // A different page, and no row appears on both.
  expect(second).not.toEqual(first);
  expect(first.filter((title) => second.includes(title))).toEqual([]);

  await page.getByRole("button", { name: "Previous" }).click();
  expect(await page.locator("ul li a").allInnerTexts()).toEqual(first);
});

test("the storage list offers nothing to delete", async ({ page }) => {
  // Deletion lives on the document page, where you can see and hear what you are
  // removing. The bulk offers here acted on a state the app cannot produce —
  // nothing marks a recording outdated in phase 1 — and duplicated a control
  // that was already better placed.
  await openUsage(page);
  await expect(page.getByRole("button", { name: /^Free / })).toHaveCount(0);
  await expect(page.getByText(/could be freed/)).toHaveCount(0);

  // The breakdown itself still answers the question it is there for.
  await expect(page.getByText(/recordings/).first()).toBeVisible();
  await expect(page.locator("ul li a").first()).toBeVisible();
});
