import { expect, test, type Page, type Route } from "@playwright/test";
// The real key, imported rather than mirrored. A hand-copied constant drifts
// silently: when it stopped matching, `signInAs` wrote a key nobody read, every
// `/app/*` route rendered "Sign in to continue", and the route walk below still
// passed because an access-denied page is not an empty one.
import { SESSION_KEY } from "../../src/mocks/keys";

/**
 * The phase 1 offline guarantee, as an executable check.
 *
 * `IMPLEMENTATION_PLAN.md` M01 requires an "offline-runtime test [that] blocks
 * external requests", and `FEATURE_ARCHITECTURE.md` §1 is specific about what
 * must never happen: no CDN fonts, no analytics, no remote images, no Clerk, no
 * AWS. The gate for phase 1 is zero external runtime requests, and the only
 * honest way to state that is to deny them at the network layer and see whether
 * the app still works.
 *
 * This is the test that catches the mistake nobody notices by looking: a
 * `next/font/google` import, an `<img>` pointing at a stock photo, a telemetry
 * ping, an icon library reaching for a sprite sheet. Each of those renders
 * perfectly on a developer's machine and fails the phase gate.
 */

const ORIGIN = "http://localhost:3043";

const ROUTES = [
  "/",
  "/sign-in",
  "/demo",
  "/demo/reading-along",
  "/app",
  "/app/new",
  "/app/library",
  "/app/jobs",
  "/app/usage",
  "/app/settings",
  "/app/documents/doc_meditations",
  "/app/documents/doc_meditations/edit",
  "/app/read/ver_meditations_joanna",
] as const;

/**
 * Deny everything that is not same-origin, and record it. Aborting rather than
 * merely reporting is what makes this a guarantee: a page that secretly depends
 * on an external asset breaks here instead of passing with a warning.
 */
const denyExternalRequests = async (page: Page): Promise<string[]> => {
  const attempts: string[] = [];

  await page.route("**/*", async (route: Route) => {
    const url = new URL(route.request().url());

    if (
      url.origin === ORIGIN ||
      url.protocol === "data:" ||
      url.protocol === "blob:"
    ) {
      await route.continue();
      return;
    }

    attempts.push(`${route.request().method()} ${url.href}`);
    await route.abort("blockedbyclient");
  });

  return attempts;
};

/**
 * Sign in before any script runs, so a private route can be opened directly.
 * Writes the identity *key*, which is what the mock session stores — the user
 * id lives in `MOCK_IDENTITIES` and is resolved from the key by the handlers.
 */
const signInAs = (page: Page, identityKey: "boyan" | "reader" | "outsider") =>
  page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, identityKey] as const,
  );

test("every route renders with all external requests blocked", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  await signInAs(page, "boyan");
  const attempts = await denyExternalRequests(page);

  // Prove the session took before walking anything. Without this, a broken
  // `signInAs` leaves every private route showing "Sign in to continue" — which
  // is not an empty body, so the loop below would pass while visiting seven
  // copies of the same page and testing none of the real ones.
  await page.goto("/app", { waitUntil: "networkidle" });
  await expect(
    page.getByRole("heading", { name: "Home", level: 1 }),
  ).toBeVisible();

  for (const route of ROUTES) {
    await page.goto(route, { waitUntil: "networkidle" });

    // Something rendered. A blank body would satisfy "no external requests"
    // trivially, which is why that assertion is paired with this one.
    await expect(page.locator("body")).not.toBeEmpty();
  }

  expect(
    attempts,
    `Phase 1 must make no external runtime requests. Blocked:\n${attempts.join("\n")}`,
  ).toEqual([]);

  expect(
    // MSW prints its own startup notice; anything else is ours.
    consoleErrors.filter((text) => !text.includes("[MSW]")),
    `Console errors while walking every route:\n${consoleErrors.join("\n")}`,
  ).toEqual([]);
});

test("the mock API answers before the first component asks", async ({
  page,
}) => {
  // The bug: rendering a query-enabled component before the service worker
  // controls the page. Its first request escapes to the Next server, which
  // answers 404, and the user sees an error state nobody designed.
  //
  // The discriminator is `fromServiceWorker()`, not the status code. MSW's
  // synthesised responses DO surface as ordinary 200s here, so counting
  // `/api/` responses proves nothing — what distinguishes a mocked response
  // from one Next produced is which side answered it.
  const apiResponses: string[] = [];
  const serverAnsweredApi: string[] = [];
  page.on("response", (response) => {
    const { pathname } = new URL(response.url());
    if (!pathname.startsWith("/api/")) return;
    apiResponses.push(pathname);
    if (!response.fromServiceWorker()) {
      serverAnsweredApi.push(`${response.status()} ${pathname}`);
    }
  });

  await signInAs(page, "boyan");
  await page.goto("/app", { waitUntil: "networkidle" });

  await expect(
    page.getByRole("heading", { name: "Home", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Recent documents")).toBeVisible();

  // The dashboard asked for something. Without this, a page that made no
  // request at all would satisfy the assertion below trivially.
  expect(apiResponses).toContain("/api/v1/home");

  expect(
    serverAnsweredApi,
    `These API requests reached the Next server instead of the mock:\n${serverAnsweredApi.join("\n")}`,
  ).toEqual([]);
});

test("a non-allowlisted account is refused the workspace", async ({ page }) => {
  // D009 separates "authenticated" from "allowed". The bug this catches is the
  // two being collapsed, which would hand the workspace to any signed-in
  // account — the exact failure that makes synthesis cost unbounded.
  await signInAs(page, "outsider");
  await page.goto("/app", { waitUntil: "networkidle" });

  await expect(
    page.getByRole("heading", { name: "Access denied" }),
  ).toBeVisible();
  await expect(page.getByText("Recent documents")).toHaveCount(0);
});

test("each identity sees only its own library", async ({ page }) => {
  // The acceptance criterion is "two mock identities work", and the only thing
  // that demonstrates it is the data changing. The bug: one shared storage key,
  // so both identities see the same documents and the ownership model is never
  // exercised before M05 builds it for real.
  //
  // Driven through the real sign-in UI rather than `signInAs`, for a reason
  // worth recording: `addInitScript` re-runs on every navigation in the page,
  // so a seeded session silently overwrites any later switch and the test
  // passes while proving nothing.
  await page.goto("/sign-in");
  await page.getByRole("button", { name: /Boyan Liu/ }).click();

  await expect(
    page.getByRole("heading", { name: "Home", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Meditations, Book II").first()).toBeVisible();
  await expect(page.getByText("Four short poems")).toHaveCount(0);

  await page.goto("/sign-in");
  await page.getByRole("button", { name: /Second Reader/ }).click();

  await expect(
    page.getByRole("heading", { name: "Home", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Four short poems")).toBeVisible();
  await expect(page.getByText("Meditations, Book II")).toHaveCount(0);
});
