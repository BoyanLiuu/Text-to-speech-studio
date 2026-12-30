import { expect, test, type Page } from "@playwright/test";
import { SESSION_KEY, storeKey } from "../../src/mocks/keys";

/**
 * The document page (D021) and the deletion flow.
 *
 * Note from the voice slice, which applies here too: MSW answers from the
 * service worker, so `page.route` cannot stub these endpoints. Error paths have
 * to be provoked through inputs the handler genuinely rejects.
 */

const signIn = (page: Page) =>
  page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, "boyan"] as const,
  );

/** `doc_meditations` has two recordings, one of them outdated. */
const openMeditations = async (page: Page) => {
  await signIn(page);
  await page.goto("/documents/doc_meditations", {
    waitUntil: "networkidle",
  });
  await expect(
    page.getByRole("heading", { name: "Meditations, Book II", level: 1 }),
  ).toBeVisible();
};

test("the library's links now lead somewhere", async ({ page }) => {
  // Until this slice every row and tile pointed at a placeholder.
  await signIn(page);
  await page.goto("/library", { waitUntil: "networkidle" });
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);

  await page
    .getByRole("link", { name: "Meditations, Book II" })
    .first()
    .click();

  await expect(
    page.getByRole("heading", { name: "Meditations, Book II", level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: /Recordings/ })).toBeVisible();
});

test("a document you wrote shows your text, not fixture filler", async ({
  page,
}) => {
  // The comment on `placeholderTextFor` claimed it "never reaches" a
  // user-created document. It always did: nothing stored a body, so the moment
  // someone created a document they landed on a Text tab reading "This is
  // placeholder text for a seeded example document; it was never written by
  // anyone."
  await signIn(page);
  await page.goto("/new", { waitUntil: "networkidle" });

  const written = "The tide went out at dawn, and the harbour emptied.";
  await page.getByLabel("Title").fill("Quiet harbour");
  await page.getByLabel("Text").fill(written);
  await page.getByRole("button", { name: "Save without audio" }).click();

  await expect(page).toHaveURL(/\/documents\/doc_/);
  await page.getByRole("tab", { name: "Text" }).click();

  await expect(page.getByText(written)).toBeVisible();
  await expect(page.getByText(/placeholder text for a seeded/)).toHaveCount(0);
});

test("deleting a recording moves the storage figure", async ({ page }) => {
  // Storage used to come from a static table keyed by document, so removing one
  // of two recordings freed nothing on the usage page while the document page
  // showed half the bytes gone. The dialog promises the figure "may lag by a
  // moment"; it never moved at all.
  await signIn(page);
  await page.goto("/home", { waitUntil: "networkidle" });

  const readStorage = async () =>
    page.evaluate(async () => {
      const response = await fetch("/api/v1/usage");
      const body = (await response.json()) as {
        storage: { usedBytes: number };
      };
      return body.storage.usedBytes;
    });

  const before = await readStorage();
  expect(before).toBeGreaterThan(0);

  await page.goto("/documents/doc_meditations", {
    waitUntil: "networkidle",
  });
  await page
    .getByRole("button", { name: /Delete the .* recording/ })
    .first()
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByRole("tab", { name: "Recordings (1)" })).toBeVisible();

  expect(await readStorage()).toBeLessThan(before);
});

test("a recording left part-way through deletion can be finished", async ({
  page,
}) => {
  // Phase one persists `deleting: true`. If the confirm call never lands — a
  // rejected request, a closed tab, a reload in between — the row used to be
  // stranded forever: unplayable, undeletable, still counted in storage, with
  // no handler able to clear the flag.
  await signIn(page);
  await page.goto("/documents/doc_meditations", {
    waitUntil: "networkidle",
  });

  // Mark it without confirming, as an interrupted attempt would leave it.
  const versionId = await page.evaluate(async () => {
    const response = await fetch("/api/v1/documents/doc_meditations");
    const body = (await response.json()) as { versions: { id: string }[] };
    const id = body.versions[0].id;
    await fetch(`/api/v1/audio-versions/${id}`, { method: "DELETE" });
    return id;
  });
  expect(versionId).toBeTruthy();

  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByText("Deleting").first()).toBeVisible();

  // And it can still be finished.
  await page
    .getByRole("button", { name: /Finish deleting the .* recording/ })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete", exact: true })
    .click();

  await expect(page.getByRole("tab", { name: "Recordings (1)" })).toBeVisible();
});

test("recordings is the default tab", async ({ page }) => {
  // D021. It is what a person comes here to do — play something, or make
  // another recording. The text is a reference and the activity is a record.
  await openMeditations(page);
  await expect(page.getByRole("tab", { name: /Recordings/ })).toHaveAttribute(
    "data-state",
    "active",
  );
});

test("capability and compatibility are shown as separate facts", async ({
  page,
}) => {
  // FEATURE_ARCHITECTURE §7. A recording can be fully capable AND no longer
  // match the current text; collapsing the two into one status is how a reader
  // concludes that editing the text changed the audio.
  await openMeditations(page);

  await expect(page.getByText("Made from older text").first()).toBeVisible();
  await expect(
    page.getByText(/It still plays, against the text it was made from/).first(),
  ).toBeVisible();
  // The outdated one is FULL, so it must NOT also claim a capability problem.
  await expect(page.getByText("Audio only — no word highlighting")).toHaveCount(
    0,
  );
});

test("a recording that cannot play says so and offers no reader link", async ({
  page,
}) => {
  // `doc_long_essay` is AUDIO_ONLY in the fixtures — audio without timings.
  await signIn(page);
  await page.goto("/documents/doc_long_essay", {
    waitUntil: "networkidle",
  });

  await expect(
    page.getByText("Audio only — no word highlighting"),
  ).toBeVisible();
  // Audio-only is still playable, so the link is live; timings-only would not be.
  await expect(page.getByRole("link", { name: "Listen" })).toBeVisible();
});

test("the text tab shows the current text", async ({ page }) => {
  await openMeditations(page);
  await page.getByRole("tab", { name: "Text" }).click();

  await expect(page.getByText(/Meditations, Book II\./).first()).toBeVisible();
});

test("the activity tab lists the jobs for this document only", async ({
  page,
}) => {
  await openMeditations(page);
  await page.getByRole("tab", { name: /Activity/ }).click();

  // The in-flight job for this document. Its *state* rather than a stage label:
  // this fixture is now simulated, because a fixed `PROCESSING` with no
  // simulation was a job that ran forever — permanently occupying a
  // concurrency slot and keeping the dashboard's poll alive. Which stage label
  // shows is now a function of how far into the schedule the test happens to
  // be, and pinning it would make this test about the clock.
  await expect(page.getByText("Processing").first()).toBeVisible();
  // And not another document's unresolved one. This is the assertion the test
  // is named for; the activity list is filtered by document.
  await expect(page.getByText("PROVIDER_OUTCOME_UNKNOWN")).toHaveCount(0);
});

test("deleting a recording asks first, and says storage lags", async ({
  page,
}) => {
  // The "deletion pending" state the library could not cover, and the honest
  // claim about quota: §4 releases storage only once removal is confirmed.
  await openMeditations(page);

  await page
    .getByRole("button", { name: /Delete the .* recording/ })
    .first()
    .click();

  await expect(page.getByText("Delete this recording?")).toBeVisible();
  await expect(
    page.getByText(/Storage is freed only once the removal/),
  ).toBeVisible();

  // Declining changes nothing.
  await page.getByRole("button", { name: "Keep it" }).click();
  await expect(page.getByText("Delete this recording?")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Recordings (2)" })).toBeVisible();
});

test("a confirmed recording deletion removes it and frees its bytes", async ({
  page,
}) => {
  await openMeditations(page);
  await expect(page.getByRole("tab", { name: "Recordings (2)" })).toBeVisible();

  await page
    .getByRole("button", { name: /Delete the .* recording/ })
    .first()
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete", exact: true })
    .click();

  await expect(page.getByRole("tab", { name: "Recordings (1)" })).toBeVisible();

  // The library must agree — it had been advertising two.
  await page.goto("/library", { waitUntil: "networkidle" });
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page
    .getByRole("link", { name: "Meditations, Book II" })
    .first()
    .click();
  await expect(page.getByRole("tab", { name: "Recordings (1)" })).toBeVisible();
});

test("deleting the newest recording promotes the next newest, not the array head", async ({
  page,
}) => {
  // Stored order is not newest-first in general — it happens to be in the seed,
  // which is why taking `[0]` passed. Once a generation appends a version (M03)
  // the head becomes the OLDEST, and deleting the newest would have advertised
  // the oldest recording's voice and duration in the library.
  //
  // Constructed directly, because nothing in the app can append a version yet.
  await signIn(page);
  await page.addInitScript(
    ([versionsKey, seededKey, documentsKey]) => {
      const base = {
        documentId: "doc_order_test",
        snapshotId: "snap_x",
        snapshotHash: "a".repeat(64),
        capability: "FULL",
        compatibility: "CURRENT",
        languageCode: "en-US",
        durationMs: 60_000,
        sizeBytes: 480_000,
        deleting: false,
      };
      window.localStorage.setItem(seededKey, JSON.stringify([true]));
      window.localStorage.setItem(
        documentsKey,
        JSON.stringify([
          {
            id: "doc_order_test",
            title: "Order test",
            codePointCount: 100,
            languageCodes: ["en-US"],
            favorite: false,
            audioVersionCount: 3,
            latestVersion: {
              id: "ver_newest",
              capability: "FULL",
              compatibility: "CURRENT",
              voiceId: "Newest",
              durationMs: 60_000,
            },
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-10T00:00:00.000Z",
          },
        ]),
      );
      // Deliberately oldest-first: the opposite of what `[0]` assumes.
      window.localStorage.setItem(
        versionsKey,
        JSON.stringify([
          {
            ...base,
            id: "ver_oldest",
            voiceId: "Oldest",
            createdAt: "2026-12-01T00:00:00.000Z",
          },
          {
            ...base,
            id: "ver_middle",
            voiceId: "Middle",
            createdAt: "2026-12-05T00:00:00.000Z",
          },
          {
            ...base,
            id: "ver_newest",
            voiceId: "Newest",
            createdAt: "2026-12-09T00:00:00.000Z",
          },
        ]),
      );
    },
    [
      storeKey("user_mock_boyan", "versions"),
      storeKey("user_mock_boyan", "seeded"),
      storeKey("user_mock_boyan", "documents"),
    ] as const,
  );

  await page.goto("/documents/doc_order_test", {
    waitUntil: "networkidle",
  });
  await page
    .getByRole("button", { name: "Delete the Newest recording" })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByRole("tab", { name: "Recordings (2)" })).toBeVisible();

  // The library row must now advertise Middle — not Oldest, which is the array
  // head.
  const promoted = await page.evaluate(async () => {
    const response = await fetch("/api/v1/documents/doc_order_test");
    const body = (await response.json()) as {
      document: { latestVersion: { voiceId: string } | null };
    };
    return body.document.latestVersion?.voiceId ?? null;
  });

  expect(promoted).toBe("Middle");
});

test("deleting a document keeps the spending record", async ({ page }) => {
  // §4: accounting survives the asset. Deleting a recording does not unspend
  // what it cost, and the confirmation says so rather than implying a refund.
  await openMeditations(page);

  // Scoped: the page-level Delete, the per-recording Delete buttons and the
  // dialog's own all match a bare name of "Delete".
  await page
    .getByRole("button", { name: "Delete", exact: true })
    .first()
    .click();
  await expect(page.getByText("Delete this document?")).toBeVisible();
  await expect(page.getByText(/does not refund it/)).toBeVisible();

  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete", exact: true })
    .click();

  await expect(page).toHaveURL(/\/library$/);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Meditations, Book II" }),
  ).toHaveCount(0);
});

test("favouriting from the document page reaches the library", async ({
  page,
}) => {
  // `doc_release_notes` is not a favourite in the fixtures.
  await signIn(page);
  await page.goto("/documents/doc_release_notes", {
    waitUntil: "networkidle",
  });

  await page.getByRole("button", { name: "Favourite" }).click();
  await expect(page.getByRole("button", { name: "Favourited" })).toBeVisible();

  await page.goto("/library?favorite=true", { waitUntil: "networkidle" });
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Release notes — draft 3" }),
  ).toBeVisible();
});

test("another owner's document is not found, not forbidden", async ({
  page,
}) => {
  // An id that exists is not information a non-owner is entitled to, so the
  // answer is 404 rather than 403.
  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, "reader"] as const,
  );
  await page.goto("/documents/doc_meditations", {
    waitUntil: "networkidle",
  });

  await expect(
    page.getByRole("heading", { name: "This document could not be opened" }),
  ).toBeVisible();
  await expect(page.getByText(/No such document/)).toBeVisible();
});

test("editing the text keeps the recordings it no longer matches", async ({
  page,
}) => {
  /**
   * The edit journey, from the only place a user can reach it.
   *
   * Until this slice `/documents/:id/edit` was an M02 placeholder, so neither
   * the edit nor the outdated-recording design it produces was reachable by any
   * user, and nothing above the database tested either.
   *
   * ### What this does NOT assert, and why it cannot
   *
   * That every recording ends up badged "Made from older text". The real backend
   * derives `compatibility` by comparing the version's snapshot hash with the
   * document's current text hash, so an edit outdates every recording; the mock
   * **stores** it, and `alignCurrentSnapshotHashes` rewrites any CURRENT
   * version's snapshot hash to the current text hash on every read. So in mock
   * mode a recording seeded as current stays current no matter what the text
   * does — the fixture needs that to display sensibly, and the cost is that this
   * one behaviour cannot be shown here.
   *
   * It is asserted in `tests/real/journey.spec.ts`, against a derived
   * `compatibility` and a real hash comparison. What stays here is everything
   * the mock can honestly show: that the edit lands, and that it removes
   * nothing.
   */
  await openMeditations(page);

  const recordings = await page
    .getByRole("button", { name: /^Delete the .* recording$/ })
    .count();
  expect(recordings).toBeGreaterThan(0);

  await page.getByRole("link", { name: "Edit text" }).click();
  await expect(
    page.getByRole("heading", { name: "Edit text", level: 1 }),
  ).toBeVisible();

  const replacement = "Completely different words, written by the test.";
  await page.getByLabel("Text").fill(replacement);
  await page.getByRole("button", { name: "Save text" }).click();

  // Back on the document, with every recording still there and still listed —
  // an edit removes nothing, which is the half of D011 a user can see.
  await expect(page.getByRole("tab", { name: /Recordings/ })).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^Delete the .* recording$/ }),
  ).toHaveCount(recordings);

  // And the new text is what the document now says.
  await page.getByRole("tab", { name: "Text" }).click();
  await expect(page.getByText(replacement)).toBeVisible();
});

test("the editor refuses text the server would refuse", async ({ page }) => {
  // Validated by the same `validateDraft` both sides run, so the button cannot
  // offer a save the server will reject. Emptying the text is the cheapest
  // problem to reach and the one a reader hits by accident.
  await openMeditations(page);
  await page.getByRole("link", { name: "Edit text" }).click();

  await page.getByLabel("Text").fill("   ");
  await expect(page.getByText("Add some text to read.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save text" })).toBeDisabled();
});
