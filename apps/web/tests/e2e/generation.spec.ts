import { expect, test, type Page } from "@playwright/test";
import { SESSION_KEY, storeKey } from "../../src/mocks/keys";

/**
 * The generation lifecycle: admission, the five scenarios, retry eligibility,
 * and that a job survives navigation.
 *
 * The projection arithmetic is unit tested in
 * `packages/shared/src/generation/project.test.ts`, where a different `now` can
 * be passed instead of waiting. These cover the flow, so they do wait — which
 * is why the scenario timings are seconds rather than the minutes a real
 * provider takes.
 *
 * Scenarios are *requested* rather than injected: MSW answers from the service
 * worker, so `page.route` cannot stub these endpoints.
 *
 * No navigation here waits for `networkidle`. The jobs dashboard polls, and
 * every request goes through the MSW service worker, so the 500 ms of silence
 * that `networkidle` waits for does not reliably arrive — twelve tests in this
 * file timed out on it under a full parallel run while passing in isolation.
 * Each navigation is followed by an assertion on something the page renders,
 * which is both the wait and the check.
 */

const signIn = (page: Page) =>
  page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, "boyan"] as const,
  );

/**
 * Empty the job list, keeping everything else seeded.
 *
 * Two orderings matter, and getting either wrong looks like a flake:
 *
 *  - It must run *after* a page load, not in an init script. Seeding is guarded
 *    by a single sentinel covering every collection, so pre-setting it to skip
 *    the job fixtures also skips the documents, and nothing exists to generate
 *    from.
 *  - It must run after seeding has actually happened. A `goto` resolves on
 *    `load`, which can be before MSW has booted and answered the first read, so
 *    it waits for the sentinel rather than assuming. Writing an empty list
 *    before the seed runs is silently undone by the seed.
 */
const clearJobs = async (page: Page) => {
  await page.waitForFunction(
    (key) => window.localStorage.getItem(key) !== null,
    storeKey("user_mock_boyan", "seeded"),
  );
  await page.evaluate(
    (key) => window.localStorage.setItem(key, JSON.stringify([])),
    storeKey("user_mock_boyan", "jobs"),
  );
  await page.reload();
};

/** Start from a document with no recording, so nothing is a cache hit. */
const openUntouched = async (page: Page) => {
  await signIn(page);
  await page.goto("/documents/doc_untitled_draft");
  await clearJobs(page);
  await expect(page.getByText("Generate a recording")).toBeVisible();
};

/**
 * Start a generation from the panel and wait until the server has accepted it.
 *
 * The wait is not politeness: navigating while the POST is in flight cancels
 * it, and the job is never created at all.
 *
 * This is the only lifecycle the UI can ask for. The panel sends no scenario,
 * and the handler reads its absence as the success schedule.
 */
const generate = async (page: Page) => {
  await page.getByRole("button", { name: /^Generate (for|with) / }).click();
  // The confirmation is a toast now, not an inline alert: the panel beside it
  // already shows the running stages, so what was missing was acknowledgement
  // that the click landed rather than a second description of the new state.
  await expect(page.getByText("Generating")).toBeVisible();
};

/**
 * Start a generation on a schedule the UI cannot ask for.
 *
 * Every state in the flow inventory still has to be reachable deliberately, and
 * MSW answers from the service worker, so `page.route` cannot stub these
 * endpoints and the scenario has to be *requested*. With the `Simulate` control
 * gone, the request comes from a `fetch` the worker answers exactly as it
 * answers the panel's — the route `refuse` has always taken.
 *
 * The reload afterwards is what the click used to give for free: a job created
 * behind the page's back is not in its query cache, and polling only starts
 * once the page knows something is running.
 */
const simulate = async (page: Page, scenario: string) => {
  const accepted = await page.evaluate(async (requested) => {
    const response = await fetch("/api/v1/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        documentId: "doc_untitled_draft",
        voiceId: "Joanna",
        scenario: requested,
      }),
    });
    return response.status;
  }, scenario);
  // Loudly, rather than leaving a later assertion to time out against a job
  // that was never created.
  expect(accepted, `POST /generations refused ${scenario}`).toBe(202);
  await page.reload();
  // And wait for the worker to claim the reloaded page, the same way
  // `openUntouched` does. A `reload` resolves on `load`, which can be before MSW
  // is answering again: a `fetch` issued in that window reaches the Next.js
  // server instead and comes back as the HTML of a 404 page, which fails as
  // "Unexpected token '<'" rather than as anything to do with generation.
  //
  // Either heading: this is a readiness probe, and the panel it probes renames
  // itself to "Being made now" while a generation is in flight — which, for a
  // helper whose whole job is to start one, is the usual case.
  await expect(
    page.getByText(/Generate a recording|Being made now/),
  ).toBeVisible();
};

test("a generation can be started and is watchable", async ({ page }) => {
  await openUntouched(page);
  await generate(page);
  // The action on the toast. Reachable because the Toaster is mounted at the
  // root — inside the page it would unmount with the navigation it triggers.
  await page.getByRole("button", { name: "Watch it" }).click();

  await expect(
    page.getByRole("heading", { name: "Jobs", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText(/1 running/)).toBeVisible();
});

test("a running job survives navigating away and back", async ({ page }) => {
  // The property a timer cannot give. The state is derived from when the job
  // started, so leaving the page does not pause it and returning does not
  // restart it — which is the whole point of a durable job.
  await openUntouched(page);
  await simulate(page, "long-running");

  await page.goto("/library");
  await page.goto("/jobs");
  await expect(
    page.getByRole("heading", { name: "Jobs", level: 1 }),
  ).toBeVisible();

  await expect(page.getByText(/1 running/)).toBeVisible();
  await expect(page.getByText("Processing").first()).toBeVisible();
});

test("a successful generation finishes without being watched", async ({
  page,
}) => {
  await openUntouched(page);
  await generate(page);

  await page.goto("/jobs");
  await expect(
    page.getByRole("heading", { name: "Jobs", level: 1 }),
  ).toBeVisible();
  // The success schedule settles in six seconds; the poll is five.
  await expect(page.getByText("Nothing is running.")).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole("heading", { name: /^Finished/ })).toBeVisible();
});

test("a partial failure keeps the stage that worked and retries only the other", async ({
  page,
}) => {
  // D015. Discarding the successful stage would mean paying for it again.
  await openUntouched(page);
  await simulate(page, "partial-failure");

  await page.goto("/jobs");
  await expect(
    page.getByRole("heading", { name: "Jobs", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Partly done")).toBeVisible({ timeout: 20_000 });

  await expect(
    page.getByRole("button", { name: /Retry the word timings/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Retry the audio/ }),
  ).toHaveCount(0);
  await expect(
    page.getByText(/the one that succeeded is reused/),
  ).toBeVisible();
});

test("an unknown outcome offers no retry, and says why", async ({ page }) => {
  // The state most systems refuse to model. A disabled button would provoke
  // "why can I not retry this" and not answer it.
  await openUntouched(page);
  await simulate(page, "ambiguous-outcome");

  await page.goto("/jobs");
  await expect(
    page.getByRole("heading", { name: "Jobs", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Outcome unknown")).toBeVisible({
    timeout: 20_000,
  });

  await expect(
    page.getByText("Waiting to find out what happened"),
  ).toBeVisible();
  await expect(
    page.getByText(/could pay for the same synthesis twice/),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Retry/ })).toHaveCount(0);

  // The sections are a partition. An unresolved outcome is not terminal, and
  // filtering Running by "not terminal" put this same job under both headings
  // — counted as running, and offered the explanation twice.
  await expect(page.getByText("Outcome unknown")).toHaveCount(1);
  await expect(page.getByText("Nothing is running.")).toBeVisible();
  await expect(page.getByText("Nothing is being generated.")).toBeVisible();
});

test("the server refuses a retry of an unknown outcome even if asked directly", async ({
  page,
}) => {
  // The UI is not the authorization boundary. A client that asked anyway must
  // not be able to pay for the same synthesis twice.
  await openUntouched(page);
  await simulate(page, "ambiguous-outcome");
  await page.goto("/jobs");
  await expect(
    page.getByRole("heading", { name: "Jobs", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Outcome unknown")).toBeVisible({
    timeout: 20_000,
  });

  const refusal = await page.evaluate(async () => {
    const list = await (await fetch("/api/v1/jobs?limit=50")).json();
    const job = (
      list as { items: { id: string; status: string }[] }
    ).items.find((candidate) => candidate.status === "NEEDS_RECONCILIATION");
    const response = await fetch(`/api/v1/jobs/${job?.id}/retry`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stage: "MARKS" }),
    });
    const body = (await response.json()) as { error: { code: string } };
    return { status: response.status, code: body.error.code };
  });

  expect(refusal).toEqual({ status: 409, code: "RETRY_NOT_ELIGIBLE" });
});

test("a confirmed failure can be retried and then succeeds", async ({
  page,
}) => {
  await openUntouched(page);
  await simulate(page, "confirmed-failure");

  await page.goto("/jobs");
  await expect(
    page.getByRole("heading", { name: "Jobs", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Failed").first()).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText(/safe to try again/)).toBeVisible();

  await page.getByRole("button", { name: /Retry the audio/ }).click();
  // Retried stages run the success schedule from the moment they were retried.
  await expect(page.getByText("Processing").first()).toBeVisible({
    timeout: 20_000,
  });
});

test("polling stops once nothing is running", async ({ page }) => {
  // A dashboard that polls forever costs something to leave open. D022 stops it
  // on terminal.
  //
  // Jobs cleared first: the seeded fixtures include one in flight, so the page
  // would legitimately keep polling and the test would be asserting the
  // opposite of what it claims.
  await signIn(page);

  const polls: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/v1/jobs?")) polls.push(request.url());
  });

  await page.goto("/jobs");
  await expect(
    page.getByRole("heading", { name: "Jobs", level: 1 }),
  ).toBeVisible();
  await clearJobs(page);
  // The all-empty state, not the per-section one: with no jobs at all the page
  // shows a single empty state rather than four separate "nothing" lines. This
  // assertion is only here to prove the page re-rendered after the clear, which
  // is what makes the poll count below meaningful.
  await expect(page.getByText("No generations yet")).toBeVisible();

  const afterLoad = polls.length;
  await page.waitForTimeout(POLL_WINDOW_MS);

  expect(
    polls.length,
    `polled ${polls.length - afterLoad} more times with nothing running`,
  ).toBe(afterLoad);
});

const POLL_WINDOW_MS = 12_000;

test("asking twice for the same recording is a cache hit, not a second charge", async ({
  page,
}) => {
  // Same owner, document, snapshot and voice. FEATURE_ARCHITECTURE §2 reuses
  // the validated assets and charges nothing.
  await signIn(page);
  await page.goto("/documents/doc_spanish_news");
  await clearJobs(page);

  await page.getByRole("button", { name: /^Generate (for|with) / }).click();

  await expect(page.getByText("This already exists")).toBeVisible();
  await expect(page.getByText(/nothing was charged/)).toBeVisible();
});

test("a refusal reserves nothing", async ({ page }) => {
  // The reassurance that matters on every refusal: a refused request took no
  // reservation and no concurrency slot, so there is nothing to clean up.
  await openUntouched(page);

  const before = await page.evaluate(async () => {
    const body = (await (await fetch("/api/v1/usage")).json()) as {
      synthesis: { reservedMicrodollars: number };
    };
    return body.synthesis.reservedMicrodollars;
  });

  const refusal = await page.evaluate(async () => {
    const response = await fetch("/api/v1/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        documentId: "doc_untitled_draft",
        voiceId: "Joanna",
        refuse: "quota",
      }),
    });
    const body = (await response.json()) as { error: { code: string } };
    return { status: response.status, code: body.error.code };
  });

  expect(refusal).toEqual({ status: 409, code: "QUOTA_EXCEEDED" });

  const after = await page.evaluate(async () => {
    const body = (await (await fetch("/api/v1/usage")).json()) as {
      synthesis: { reservedMicrodollars: number };
    };
    return body.synthesis.reservedMicrodollars;
  });

  expect(after).toBe(before);
});

test("two at once is the limit, and it says so", async ({ page }) => {
  // A concurrency refusal is "try again shortly", not "no" — the message has to
  // make that difference clear or it reads as a quota problem.
  // `openUntouched` rather than a bare `goto`: the fetch below goes through the
  // MSW service worker, which has not necessarily claimed the page by the time
  // `goto` resolves. Waiting for the panel to render is waiting for the worker.
  await openUntouched(page);

  // Three *different* voices. The same voice twice is a duplicate and is
  // refused before the at-once count is ever consulted, so repeating one voice
  // would assert the concurrency message against a duplicate refusal.
  const third = await page.evaluate(async () => {
    const start = (voiceId: string) =>
      fetch("/api/v1/generations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          documentId: "doc_untitled_draft",
          voiceId,
          scenario: "long-running",
        }),
      });
    await start("Joanna");
    await start("Matthew");
    const response = await start("Ivy");
    const body = (await response.json()) as { error: { code: string } };
    return {
      status: response.status,
      code: body.error.code,
      message: (body as { error: { message: string } }).error.message,
    };
  });

  expect(third.status).toBe(409);
  expect(third.code).toBe("CONCURRENCY_EXCEEDED");
  expect(third.message).toContain("at-once");
});

test("a finished generation stops being money that is reserved", async ({
  page,
}) => {
  // `deriveUsage` reads `job.status`, and a simulated job's *stored* status is
  // a placeholder that is never updated. Handing it the raw record meant every
  // finished generation went on reporting its cost as reserved and none as
  // consumed, shrinking the allowance for good — until admission refused work
  // that had completed minutes earlier.
  await openUntouched(page);
  await generate(page);

  await page.goto("/jobs");
  await expect(page.getByText("Nothing is running.")).toBeVisible({
    timeout: 20_000,
  });

  const usage = await page.evaluate(async () => {
    const body = (await (await fetch("/api/v1/usage")).json()) as {
      synthesis: { reservedMicrodollars: number; consumedMicrodollars: number };
    };
    return body.synthesis;
  });

  expect(usage.consumedMicrodollars).toBeGreaterThan(0);
  expect(usage.reservedMicrodollars).toBe(0);
});

test("a recording the app generated is itself a cache hit next time", async ({
  page,
}) => {
  // The cache matches on version records, and a successful simulated job used
  // to create none — so nothing the app generated could ever be reused, and
  // asking for byte-identical output was admitted and charged a second time.
  // Only the seeded documents could ever produce a hit.
  await openUntouched(page);
  await generate(page);

  await page.goto("/jobs");
  await expect(page.getByText("Nothing is running.")).toBeVisible({
    timeout: 20_000,
  });

  await page.goto("/documents/doc_untitled_draft");
  await expect(page.getByText("Generate a recording")).toBeVisible();
  await page.getByRole("button", { name: /^Generate (for|with) / }).click();

  await expect(page.getByText("This already exists")).toBeVisible();
  await expect(page.getByText(/nothing was charged/)).toBeVisible();
});

test("retrying the same stage twice costs the same both times", async ({
  page,
}) => {
  // The per-stage reservation was half of the job's *accumulated* total, so
  // each retry cost half as much again as the one before it for identical work
  // — and demanded that much of the remaining allowance before permitting it.
  await openUntouched(page);
  await simulate(page, "confirmed-failure");

  await page.goto("/jobs");
  await expect(page.getByText("Failed").first()).toBeVisible({
    timeout: 20_000,
  });

  const charges = await page.evaluate(async () => {
    const read = async () => {
      const list = (await (await fetch("/api/v1/jobs?limit=50")).json()) as {
        items: { id: string; status: string; reservedMicrodollars: number }[];
      };
      return list.items.find((job) => job.status === "FAILED");
    };
    const before = await read();
    const retry = (stage: string) =>
      fetch(`/api/v1/jobs/${before?.id}/retry`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stage }),
      }).then((response) => response.json());

    const first = (await retry("AUDIO")) as { reservedMicrodollars: number };
    const second = (await retry("MARKS")) as { reservedMicrodollars: number };
    return {
      base: before?.reservedMicrodollars ?? 0,
      afterFirst: first.reservedMicrodollars,
      afterSecond: second.reservedMicrodollars,
    };
  });

  const perStage = charges.afterFirst - charges.base;
  expect(perStage).toBeGreaterThan(0);
  expect(charges.afterSecond - charges.afterFirst).toBe(perStage);
});

test("a retried POST replays instead of starting a second job", async ({
  page,
}) => {
  // The client sends an `idempotency-key` and the comment beside it promised a
  // lost response could not produce a second reservation. Nothing read the
  // header, so it did.
  await openUntouched(page);

  const outcome = await page.evaluate(async () => {
    const send = () =>
      fetch("/api/v1/generations", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "same-key-twice",
        },
        body: JSON.stringify({
          documentId: "doc_untitled_draft",
          voiceId: "Joanna",
          scenario: "long-running",
        }),
      }).then((response) => response.json());

    const first = (await send()) as { job: { id: string } | null };
    const second = (await send()) as { job: { id: string } | null };
    const list = (await (await fetch("/api/v1/jobs?limit=50")).json()) as {
      items: unknown[];
    };
    return {
      sameJob: first.job?.id === second.job?.id,
      jobCount: list.items.length,
    };
  });

  expect(outcome.sameJob).toBe(true);
  expect(outcome.jobCount).toBe(1);
});

test("a document being generated does not tell you to generate", async ({
  page,
}) => {
  // A job has no recording until it finishes, so the empty state used to render
  // *while a generation ran* and advise "choose a voice and generate one" — the
  // thing the reader had just done. Arriving straight from the editor's Generate
  // button made it worse: no confirmation, and a page telling you to start what
  // you had already started.
  await openUntouched(page);
  await simulate(page, "long-running");

  await expect(page.getByText("A recording is being made")).toBeVisible();
  await expect(page.getByText("No recordings yet")).toHaveCount(0);
  await expect(page.getByText(/Choose a voice and generate one/)).toHaveCount(
    0,
  );
});

test("the document page fills in by itself when a recording finishes", async ({
  page,
}) => {
  // It never noticed before: you generated, nothing appeared, and a manual
  // reload was the only way to see the result.
  await openUntouched(page);
  await generate(page);

  await expect(page.getByText("A recording is being made")).toBeVisible();
  // No reload, no navigation — the list fills in on its own.
  await expect(page.getByText("A recording is being made")).toHaveCount(0, {
    timeout: 25_000,
  });
  await expect(
    page.getByRole("button", { name: /Delete the/ }).first(),
  ).toBeVisible();
});

test("the same voice cannot be asked for twice while it is running", async ({
  page,
}) => {
  // The cache matches *finished* recordings, so it cannot catch this: a running
  // job has produced no version to match. Without the gate, a second press
  // admitted a second job, took a second reservation, and left two identical
  // recordings charged twice.
  await openUntouched(page);
  await simulate(page, "long-running");

  // The voice form collapses while a generation is in flight — the panel shows
  // the running stages instead, because a cost breakdown answers a question
  // already answered. The guarantee below is about the control inside it, so the
  // disclosure is opened to reach it. That it has to be opened at all is the
  // stronger version of the same guarantee.
  await page.getByText(/Make another recording in a different voice/).click();

  const button = page.getByRole("button", {
    name: /Already being made with Joanna/,
  });
  await expect(button).toBeVisible();
  await expect(button).toBeDisabled();
  // A disabled control that only restates its own state answers nothing.
  await expect(page.getByText(/Choose another voice/)).toBeVisible();
});

test("a second voice can still be generated while the first runs", async ({
  page,
}) => {
  // The reason the gate is per voice rather than "something is running". Two
  // voices of the same text is a real thing to want; the same voice twice never
  // is.
  await openUntouched(page);
  await simulate(page, "long-running");
  // See above: the form is behind a disclosure while something is being made.
  await page.getByText(/Make another recording in a different voice/).click();
  await expect(
    page.getByRole("button", { name: /Already being made with Joanna/ }),
  ).toBeDisabled();

  // One click, not two. Choosing a voice used to mean pressing Change first.
  await page.getByRole("radio", { name: /^Matthew/ }).check();

  const generateMatthew = page.getByRole("button", {
    name: /^Generate (for|with) /,
  });
  await expect(generateMatthew).toBeEnabled();
  await generateMatthew.click();
  await expect(page.getByText("Generating")).toBeVisible();
});

test("the server refuses a duplicate even if asked directly", async ({
  page,
}) => {
  // The panel is not the authorization boundary. A client that asked anyway
  // must not be able to pay twice for the same synthesis.
  await openUntouched(page);
  await simulate(page, "long-running");

  const outcome = await page.evaluate(async () => {
    const reserved = async () => {
      const body = (await (await fetch("/api/v1/usage")).json()) as {
        synthesis: { reservedMicrodollars: number };
      };
      return body.synthesis.reservedMicrodollars;
    };
    const before = await reserved();
    const response = await fetch("/api/v1/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        documentId: "doc_untitled_draft",
        voiceId: "Joanna",
      }),
    });
    const body = (await response.json()) as { error: { code: string } };
    return {
      status: response.status,
      code: body.error.code,
      before,
      after: await reserved(),
    };
  });

  expect(outcome.status).toBe(409);
  expect(outcome.code).toBe("DUPLICATE_IN_FLIGHT");
  // The claim the message makes: nothing was reserved.
  expect(outcome.after).toBe(outcome.before);
});

test("the document page prices the generation it is offering", async ({
  page,
}) => {
  // It used to offer "Generate with Joanna" and no figure, so the same decision
  // cost a stated amount in the editor and an unstated one here. The voice
  // picker it now shares with the editor brings the estimate with it.
  await openUntouched(page);

  await expect(page.getByText("Billed characters")).toBeVisible();
  await expect(page.getByText("Reserved")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^Generate for \$/ }),
  ).toBeEnabled();
});
