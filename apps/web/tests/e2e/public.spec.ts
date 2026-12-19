import { expect, test, type Page } from "@playwright/test";
import { SESSION_KEY } from "../../src/mocks/keys";
import { openReaderOptions } from "./reader-options";

/**
 * The public surfaces: the landing page, the gallery and a demo.
 *
 * D025 splits the product so the surface anyone can reach is the surface that
 * cannot spend money. These assert that split holds in both directions — a
 * visitor gets a working reader with no account, and gets no route to
 * generation at all.
 */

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

test("the front page opens a demo in one click", async ({ page }) => {
  // Straight to the reader, not to a list of one. The gallery is still reachable
  // from the demo itself, which is the direction that makes sense once there is
  // more than one.
  await page.goto("/");
  await page.getByRole("link", { name: "Try a demo" }).click();

  await expect(
    page.getByRole("heading", { name: "Reading Along", level: 1 }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/demo\/reading-along/);
});

test("the gallery is still reachable and lists the demos", async ({ page }) => {
  await page.goto("/demo");
  await expect(
    page.getByRole("heading", { name: "Demos", level: 1 }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Open it" }).first().click();
  await expect(
    page.getByRole("heading", { name: "Reading Along", level: 1 }),
  ).toBeVisible();
});

test("the demo reads along with no account and no API", async ({ page }) => {
  // The whole point of the public split: the same engine, the same fixture, and
  // nothing behind it. No sign-in happens here — if the reader needed the mock
  // API or an identity, this would fail rather than silently degrade.
  const apiCalls: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/")) apiCalls.push(request.url());
  });

  await page.goto("/demo/reading-along");
  await expect(page.getByText(/181 words timed/)).toBeVisible();
  await expect(page.getByText("1:34")).toBeVisible();

  await page.getByRole("button", { name: "Play" }).click();
  await expect
    .poll(() => highlighted(page, "readalong-word"), { timeout: 15_000 })
    .not.toBe("Reading");

  expect(apiCalls).toEqual([]);
});

test("the demo offers downloads but no way to generate", async ({ page }) => {
  // §1 and D025: a public visitor must never be able to start a paid request.
  // The exports are safe — they are the files that shipped with the build.
  await page.goto("/demo/reading-along");
  await expect(page.getByText(/181 words timed/)).toBeVisible();
  await openReaderOptions(page);

  await expect(page.getByRole("button", { name: "Text" })).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Everything (.zip)" }),
  ).toBeEnabled();
  await expect(page.getByRole("button", { name: /^Generate/ })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Workspace" })).toHaveCount(
    0,
  );
});

test("the demo's chrome never points into the workspace", async ({ page }) => {
  // Reusing the private reader brought its chrome with it: the header linked
  // "Back to the document" at `/documents/demo_reading-along`, so a
  // signed-out visitor landed on the access gate for an id no account holds.
  await page.goto("/demo/reading-along");
  await expect(page.getByText(/181 words timed/)).toBeVisible();

  await expect(
    page.getByRole("link", { name: "Back to the document" }),
  ).toHaveCount(0);
  const hrefs = await page
    .locator("a")
    .evaluateAll((links) =>
      links.map((link) => link.getAttribute("href") ?? ""),
    );
  // Nothing into the workspace at all. Listed by name rather than by prefix:
  // flattening the routes removed the `/app/` prefix this used to filter on,
  // and a bulk rewrite turned that filter into `startsWith("/")`, which matches
  // every link on the page — a test that failed loudly, but would have been
  // just as easy to "fix" by loosening it until it passed.
  const WORKSPACE = ["/home", "/library", "/jobs", "/usage", "/new"];
  for (const href of hrefs) {
    expect(WORKSPACE).not.toContain(href);
    expect(href.startsWith("/documents/")).toBe(false);
    expect(href.startsWith("/read/")).toBe(false);
  }
  // The one deliberate link out of here, an invitation rather than a dead end.
  expect(hrefs).toContain("/sign-in");
});

test("an unknown demo is a 404, not a broken reader", async ({ page }) => {
  // Letting the reader fetch a directory that is not there would report "could
  // not be opened", which reads as a fault rather than a wrong address.
  const response = await page.goto("/demo/not-a-demo");
  expect(response?.status()).toBe(404);
});

test("the demo keeps no reading position, even with a session in the browser", async ({
  page,
}) => {
  // The case that actually leaked. `currentUserId()` reads the session
  // regardless of where the bundle came from, so a visitor who also had a
  // workspace session had `readalong:progress:<user>:demo_reading-along`
  // written for them — which then showed up in the settings inventory as a
  // recording with a saved position, for a recording no library holds.
  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, "boyan"] as const,
  );
  await page.goto("/demo/reading-along");
  await expect(page.getByText(/181 words timed/)).toBeVisible();
  await expect(page.getByText(/181 words timed/)).toBeVisible();
  await expect(page.getByText("1:34")).toBeVisible();
  await page.getByLabel("Position").fill("40000");

  // Leaving is what triggers a save — the periodic one is every ten seconds,
  // and waiting for it would make this a test about the interval. Without a
  // navigation nothing is written either way, so the assertion below would pass
  // whether or not the leak existed.
  await page.getByRole("link", { name: "All demos" }).first().click();
  await expect(
    page.getByRole("heading", { name: "Demos", level: 1 }),
  ).toBeVisible();

  const progressKeys = await page.evaluate(() =>
    Object.keys(window.localStorage).filter((key) =>
      key.startsWith("readalong:progress:"),
    ),
  );
  expect(progressKeys).toEqual([]);
});

test("signing in is offered, and is the only way into the workspace", async ({
  page,
}) => {
  await page.goto("/demo/reading-along");
  await page.getByRole("link", { name: /Sign in to make your own/ }).click();
  await expect(page).toHaveURL(/\/sign-in/);

  // And the workspace itself refuses without one.
  await page.goto("/library");
  await expect(page.getByText(/Sign in to continue/)).toBeVisible();
});

test("the private reader still works, so the shared source did not break it", async ({
  page,
}) => {
  // The bundle's source became a prop so the demo could reuse this screen. The
  // thing to prove is that the private path still reaches the API version.
  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, "boyan"] as const,
  );
  await page.goto("/read/ver_reading_along");
  await expect(page.getByText(/181 words timed/)).toBeVisible();
  await expect(page.getByText("LOCAL FIXTURE")).toBeVisible();
});
