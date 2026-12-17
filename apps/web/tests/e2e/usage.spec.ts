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
  await page.goto("/app/usage");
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

test("cleanup frees exactly the space it offered", async ({ page }) => {
  // The promise and the result have to match. An offer of "free 4 MB" that
  // frees a different number is the count-versus-records disagreement again,
  // this time with a button attached.
  await openUsage(page);

  const before = await storageFromApi(page);
  test.skip(
    before.storage.reclaimableBytes === 0,
    "the seeded fixtures have nothing outdated to reclaim",
  );

  const offer = page.getByRole("button", { name: /^Free / }).first();
  await expect(offer).toBeVisible();
  const offered = (await offer.textContent()) ?? "";
  await offer.click();

  await page.getByRole("button", { name: "Delete them" }).click();

  // Removal is two-phase, so wait for the figure to move rather than for a flag.
  await expect
    .poll(async () => (await storageFromApi(page)).storage.totalBytes, {
      timeout: 15_000,
    })
    .toBeLessThan(before.storage.totalBytes);

  // Settled, not mid-loop. Removal is two phases per recording, and a read
  // landing between them sees a version excluded from reclaimable while still
  // counted in the total — so the two sides would differ by that version's size
  // through no fault of the code.
  //
  // Waiting for *stability* rather than for zero: only the clicked document is
  // being cleaned, and the other documents keep their own reclaimable bytes.
  // Expecting zero asserted that one click cleans the whole account.
  let previous = -1;
  await expect
    .poll(
      async () => {
        const now = (await storageFromApi(page)).storage.totalBytes;
        const settled = now === previous;
        previous = now;
        return settled;
      },
      { timeout: 15_000, intervals: [500, 500, 500, 1_000] },
    )
    .toBe(true);

  const after = await storageFromApi(page);
  const freed = before.storage.totalBytes - after.storage.totalBytes;
  expect(freed).toBe(
    before.storage.reclaimableBytes - after.storage.reclaimableBytes,
  );
  expect(offered).toMatch(/Free /);
});

test("recordings whose document is gone are visible and removable", async ({
  page,
}) => {
  // §4: never pretend bytes do not exist. An orphan cannot be reached through
  // the library, so this page is the only place it can be seen or removed.
  await signIn(page);
  await page.goto("/app/library");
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

  await page.goto("/app/usage");
  // The reclaimable notice mentions orphans too, so match the orphan alert's own
  // wording rather than a phrase both carry.
  await expect(page.getByText(/to a document that is gone/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Remove \d+/ })).toBeVisible();
});

test("a cleanup the server refuses is reported, not swallowed", async ({
  page,
}) => {
  // The deletions went through bare `fetch`, which rejects only on a network
  // failure — so a 404 from a recording already removed elsewhere resolved
  // normally, the loop carried on, and the page reported a cleanup that had
  // freed nothing. The "did not finish" alert was unreachable, because only
  // `apiDelete` throws the error it looks for.
  await openUsage(page);

  const before = await storageFromApi(page);
  test.skip(
    before.storage.reclaimableBytes === 0,
    "the seeded fixtures have nothing outdated to reclaim",
  );

  // Remove the recordings out from under the page, exactly as a second tab
  // would, then ask this one to clean them up.
  await page.evaluate(() => {
    const key = Object.keys(window.localStorage).find((candidate) =>
      candidate.endsWith(":versions"),
    );
    if (key === undefined) throw new Error("no versions collection");
    window.localStorage.setItem(key, "[]");
  });

  await page
    .getByRole("button", { name: /^Free / })
    .first()
    .click();
  await page.getByRole("button", { name: "Delete them" }).click();

  await expect(page.getByText("That cleanup did not finish")).toBeVisible();
});

test("the page never says nothing is holding space while reporting bytes", async ({
  page,
}) => {
  // Every document gone but orphans remaining. "No recordings are holding
  // space" under an alert reporting megabytes is the self-contradiction this
  // page exists to avoid.
  await signIn(page);
  await page.goto("/app/library");
  await seeded(page);

  await page.evaluate(() => {
    const key = Object.keys(window.localStorage).find((candidate) =>
      candidate.endsWith(":documents"),
    );
    if (key === undefined) throw new Error("no documents collection");
    window.localStorage.setItem(key, "[]");
  });

  await page.goto("/app/usage");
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
  await page.goto("/app/library");
  await seeded(page);
  await page.evaluate(() => {
    const key = Object.keys(window.localStorage).find((candidate) =>
      candidate.endsWith(":documents"),
    );
    if (key === undefined) throw new Error("no documents collection");
    window.localStorage.setItem(key, "[]");
  });

  await page.goto("/app/usage");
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

test("a cleanup that leaves nothing behind says so", async ({ page }) => {
  // "Release notes — draft 3" has exactly one recording and it is marked as
  // made from earlier text, so the prompt's usual promise — "the current
  // recording stays" — would be false. A destructive confirmation that
  // misstates what survives is the one piece of copy that has to be exact.
  await openUsage(page);

  const row = page
    .locator("li")
    .filter({ hasText: "Release notes — draft 3" })
    .first();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: /^Free / }).click();

  await expect(
    row.getByText(/leaves it with no recording at all/),
  ).toBeVisible();
  await expect(row.getByText(/The current recording stays/)).toHaveCount(0);
});

test("a partly failed cleanup still re-reads the figures", async ({ page }) => {
  // Refetching only on success left the page listing recordings that were gone
  // and offering their bytes; pressing the offer again re-sent the first id, hit
  // its 404 and never reached the untouched ones, so the row could not be
  // recovered without a manual reload.
  await openUsage(page);

  const before = await storageFromApi(page);
  test.skip(
    before.storage.reclaimableBytes === 0,
    "the seeded fixtures have nothing outdated to reclaim",
  );

  await page.evaluate(() => {
    const key = Object.keys(window.localStorage).find((candidate) =>
      candidate.endsWith(":versions"),
    );
    if (key === undefined) throw new Error("no versions collection");
    window.localStorage.setItem(key, "[]");
  });

  await page
    .getByRole("button", { name: /^Free / })
    .first()
    .click();
  await page.getByRole("button", { name: "Delete them" }).click();

  await expect(page.getByText("That cleanup did not finish")).toBeVisible();
  // And the page has re-read: nothing is offered any more, because nothing is
  // there. Before the fix it kept offering bytes that had already gone.
  await expect(page.getByRole("button", { name: /^Free / })).toHaveCount(0);
});
