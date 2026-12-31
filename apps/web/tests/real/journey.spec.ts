import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";

const run = promisify(execFile);

/**
 * What this suite's documents are called, and the only place that decides it.
 *
 * The timestamp keeps two runs from colliding; the prefix is what the sweep is
 * given, so a run that died before its own deletion cannot poison the next one.
 */
const TITLE_PREFIX = "E2E journey ";
const title = `${TITLE_PREFIX}${Date.now()}`;

/**
 * The session, written before any script on the page runs.
 *
 * There is no sign-in screen in a real build — mock sign-in hands an allowlisted
 * session to whoever clicks, so it is compiled out — and Clerk arrives at M09.
 * Until then the session is a local-storage key, which is exactly what the
 * README tells a human to do.
 */
const signIn = async (page: Page) => {
  // Left in place for the Clerk rewrite to replace. Writing this key does
  // nothing now — the server reads a Clerk subject and nothing else.
  await page.addInitScript(() => {
    window.localStorage.setItem("readalong:session", "boyan");
  });
};

/**
 * The suite's side of the backend, as a child process.
 *
 * Not an import. Playwright loads spec files as CommonJS and `packages/server` is
 * ESM that uses `import.meta`, so importing the worker here is a syntax error —
 * and a separate process is closer to the truth anyway, because in production the
 * worker IS one. A spec that called it in-process would be testing a topology the
 * product does not have.
 *
 * Takes the script's arguments: no arguments drains, `sweep <prefix>` deletes.
 */
const e2eScript = async (...args: string[]) => {
  const { stdout, stderr } = await run(
    "pnpm",
    ["--filter", "@readalong/server", "drain:e2e", ...args],
    { cwd: "../.." },
  );
  return stdout + stderr;
};

/**
 * Finish every pending stage, with the real provider.
 *
 * The speech is real, which is why this is the slowest step here. Substituting it
 * was the first attempt, and a fake MP4 header is not decodable — the reader
 * answered "The audio could not be played", which is most of what this suite
 * exists to rule out. Eight words of `say` costs about fifteen seconds and makes
 * every served byte a byte the product produced.
 */
const drainQueue = async () => {
  expect(
    await e2eScript(),
    "the drain script did not finish the queue",
  ).toContain("queue empty");
};

test.afterAll(async () => {
  /**
   * Finish the queue first, then remove what a failed run left behind.
   *
   * Both halves matter, and the drain is the one that is not obvious. Deleting a
   * document does not cancel a job already admitted for it, and §3's limit of
   * three at-once generations counts PENDING ones — so a run that died between
   * admission and the drain left a slot occupied forever, and the fourth such
   * run was refused 409 before it could do anything. The suite poisoned itself,
   * three runs ahead of the symptom.
   *
   * The sweep is scoped by title prefix, so it cannot reach anything a human
   * made. The passing path deletes its own document through the UI, because that
   * deletion is behaviour under test.
   */
  await drainQueue();
  await e2eScript("sweep", TITLE_PREFIX);
});

/**
 * Skipped, with the reason rather than a silent `.skip`.
 *
 * This suite signed in by writing `readalong:session` into local storage, which
 * worked because the server believed an `x-mock-identity` header when
 * `MOCK_IDENTITY` was set. Both are gone: Clerk is the only way to have a
 * session, and a real browser cannot be handed one by setting a key.
 *
 * Un-skipping needs `@clerk/testing` — `clerkSetup()` in a global setup and
 * `setupClerkTestingToken()` per page, against a `+clerk_test@example.com` user —
 * which is its own slice. Everything else in here is unchanged and still the
 * only coverage of real browser → real HTTP → real backend, so it is quarantined
 * rather than deleted.
 */
test.skip("a document can be written, generated, read and deleted", async ({
  page,
}) => {
  await signIn(page);

  // ---- the workspace renders against the real API -------------------------
  //
  // This alone would have caught the gate that showed "This build has no
  // backend" against a running backend, and the identity header missing from
  // `apiGetNullable` — the session request is what decides whether the shell
  // renders at all.
  await page.goto("/home");
  await expect(
    page.getByRole("heading", { name: "Home", level: 1 }),
  ).toBeVisible();

  // ---- writing, which is a POST and therefore needs the header ------------
  //
  // The mutating builders were the three that omitted it. Saving a document
  // answered "No active session" while the library it would join was on screen.
  await page.goto("/new");
  await page.getByLabel("Title").fill(title);
  await page
    .getByLabel("Text")
    .fill("Hello there. This is the journey test speaking.");

  /**
   * The POST itself, not the word on screen.
   *
   * "Generating" appears while the mutation is in flight, so waiting for it and
   * draining answered "queue empty" against a job whose rows did not exist yet —
   * once in five runs, because spawning the drain usually takes longer than the
   * request. The response is the only thing that means the stages are there.
   */
  const created = page.waitForResponse(
    (response) =>
      // The exact path. `includes("/api/v1/generations")` matched
      // `/api/v1/generations/estimate` — also a POST, answered first, and 200.
      new URL(response.url()).pathname === "/api/v1/generations" &&
      response.request().method() === "POST",
  );

  await page.getByRole("button", { name: /^Generate/ }).click();
  // 202, not 200: accepted, where 200 would mean an existing recording was
  // reused and nothing was charged (§8).
  expect((await created).status()).toBe(202);
  // The panel heading, not the "Generating" toast: the toast dismisses itself
  // after four seconds and the page navigates out from under it, so asserting on
  // it was asserting on timing.
  await expect(
    page.getByRole("heading", { name: "Being made now" }),
  ).toBeVisible();

  // ---- the stages are real rows, drained by a real separate process --------
  await drainQueue();

  // ---- the reader opens the recording the worker produced ------------------
  await page.goto("/library");
  await page.getByRole("link", { name: title }).click();

  /**
   * The asset URL resolves from the browser, with no header.
   *
   * The assertion this suite exists for. The reader fetches marks with `fetch`
   * and audio through a media element, and a media element cannot send a custom
   * header — which is why the route verifies a signed URL instead. Asserted on
   * the response the page itself got, because a 401 here renders as "could not
   * be loaded" and nothing else.
   *
   * Registered BEFORE the click. Waiting afterwards passed nothing and failed on
   * the timeout: the reader fetches marks as it mounts, so the response had
   * already come and gone by the time anything was listening.
   */
  const marksResponse = page.waitForResponse(
    (response) => response.url().includes("/assets/marks.jsonl"),
    { timeout: 30_000 },
  );

  await page.getByRole("link", { name: "Listen" }).click();

  // `LOCAL FIXTURE`, because every recording this backend makes is locally
  // produced and §1 requires it to say so.
  await expect(page.getByText("LOCAL FIXTURE")).toBeVisible();

  const marks = await marksResponse;
  const body = await marks.text();
  expect(marks.status(), body).toBe(200);
  expect(body).toContain('"type":"word"');

  // And no error panel: the reader says what it could not do, so an empty one is
  // the strongest single statement that the bundle was usable.
  await expect(page.getByText(/could not be/i)).toHaveCount(0);

  /**
   * ---- editing the text outdates the recording, and keeps it ----------------
   *
   * D011's visible half, and the real backend is the only place it can be
   * asserted: `compatibility` is derived by comparing this recording's snapshot
   * hash with the document's current text hash, so an edit makes it OUTDATED
   * with nothing written to the version at all. The mock stores that field and
   * realigns it on every read, so the mock suite cannot show this — see the note
   * in `document.spec.ts`.
   *
   * No regeneration, so this costs no synthesis.
   */
  await page.goto("/library");
  await page.getByRole("link", { name: title }).click();
  await page.getByRole("link", { name: "Edit text" }).click();
  await page
    .getByLabel("Text")
    .fill("Entirely different words, so the hashes cannot match.");
  await page.getByRole("button", { name: "Save text" }).click();

  await expect(page.getByRole("tab", { name: /Recordings/ })).toBeVisible();
  await expect(page.getByText("Made from older text")).toBeVisible();
  // Still playable: outdated is not broken, and the reader says which text it is
  // reading rather than refusing.
  await expect(page.getByRole("link", { name: "Listen" })).toBeVisible();

  // ---- deletion, which is a DELETE and so needed the header too -------------
  //
  // Also this suite's cleanup. Doing it through the UI rather than in a hook
  // means the teardown is itself an assertion: it only passes if the document
  // really leaves the library.
  await page.goto("/library");
  await page.getByRole("link", { name: title }).click();
  // Exact, because the per-recording buttons are labelled "Delete the Joanna
  // recording" and a substring match resolved to two.
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete", exact: true })
    .click();

  await expect(page.getByRole("link", { name: title })).toHaveCount(0);
});
