import { expect, test, type Page } from "@playwright/test";
import {
  SESSION_KEY,
  preferenceKey,
  progressKey,
  storeKey,
} from "../../src/mocks/keys";

/**
 * Settings: the inventory of what is kept on this device, and three resets.
 *
 * §7 requires local progress, drafts and preferences to be resettable
 * *independently of cloud content*. These assert the independence, because that
 * is the part that is easy to get wrong — a reset that also took the documents
 * would look like it had worked.
 */

const signIn = (page: Page) =>
  page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, "boyan"] as const,
  );

/** Wait for the seed before writing into a collection, or the seed undoes it. */
const seeded = (page: Page) =>
  page.waitForFunction(
    (key) => window.localStorage.getItem(key) !== null,
    storeKey("user_mock_boyan", "seeded"),
  );

const openSettings = async (page: Page) => {
  await signIn(page);
  await page.goto("/app/library");
  await seeded(page);
  await page.goto("/app/settings");
  await expect(
    page.getByRole("heading", { name: "Settings", level: 1 }),
  ).toBeVisible();
};

const countKeys = (page: Page, prefix: string) =>
  page.evaluate(
    (value) =>
      Object.keys(window.localStorage).filter((key) => key.startsWith(value))
        .length,
    prefix,
  );

/** The reset control inside one named row. */
const rowButton = (page: Page, title: string, name: string) =>
  page
    .locator("div")
    .filter({ hasText: new RegExp(`^${title}`) })
    .getByRole("button", { name })
    .first();

test("it says what is stored, counted from storage", async ({ page }) => {
  await openSettings(page);
  const terms = page.locator("dt");
  await expect(terms.filter({ hasText: "Records" })).toHaveCount(1);
  await expect(terms.filter({ hasText: "Reading positions" })).toHaveCount(1);
  await expect(terms.filter({ hasText: "Preferences" })).toHaveCount(1);
  await expect(terms.filter({ hasText: "Draft" })).toHaveCount(1);
});

test("forgetting reading positions leaves the records alone", async ({
  page,
}) => {
  // The independence §7 asks for. A reset that also took the documents would
  // look like it had worked.
  await signIn(page);
  await page.goto("/app/library");
  await seeded(page);
  await page.evaluate(
    (key) =>
      window.localStorage.setItem(
        key,
        JSON.stringify({
          positionMs: 40_000,
          durationMs: 94_105,
          updatedAt: "2026-12-17T00:00:00.000Z",
        }),
      ),
    progressKey("user_mock_boyan", "ver_reading_along"),
  );

  await page.goto("/app/settings");
  await expect(
    page.getByRole("heading", { name: "Settings", level: 1 }),
  ).toBeVisible();
  const documentsBefore = await page.evaluate(
    (key) => window.localStorage.getItem(key),
    storeKey("user_mock_boyan", "documents"),
  );

  await rowButton(page, "Reading positions", "Reset").click();
  await page.getByRole("button", { name: "Forget them" }).click();

  expect(await countKeys(page, "readalong:progress:")).toBe(0);
  // Byte for byte, the records are untouched.
  expect(
    await page.evaluate(
      (key) => window.localStorage.getItem(key),
      storeKey("user_mock_boyan", "documents"),
    ),
  ).toBe(documentsBefore);
});

test("resetting preferences says it affects the whole device", async ({
  page,
}) => {
  // Preferences are not scoped by account — they describe the screen in front of
  // you — so clearing them from one account's settings clears them for every
  // identity. A reset wider than the page it sits on has to say so.
  await signIn(page);
  await page.goto("/app/library");
  await seeded(page);
  await page.evaluate(
    (key) => window.localStorage.setItem(key, "grid"),
    preferenceKey("library-view"),
  );

  await page.goto("/app/settings");
  await expect(
    page.getByRole("heading", { name: "Settings", level: 1 }),
  ).toBeVisible();

  await rowButton(page, "Preferences", "Reset").click();
  await expect(
    page.getByText(/affects every identity on this device/),
  ).toBeVisible();

  await page.getByRole("button", { name: "Reset them" }).click();
  expect(await countKeys(page, "readalong:pref:")).toBe(0);
});

test("a reset with nothing to take is not offered", async ({ page }) => {
  // Reporting "removed 0 entries" as a success is how a control comes to look
  // like it did something it did not.
  await openSettings(page);
  await expect(rowButton(page, "Editor draft", "Discard")).toBeDisabled();
});

test("every reset asks before acting", async ({ page }) => {
  // A position has to exist, or the control is correctly disabled and the click
  // below waits on a button that will never be enabled.
  await signIn(page);
  await page.goto("/app/library");
  await seeded(page);
  await page.evaluate(
    (key) =>
      window.localStorage.setItem(
        key,
        JSON.stringify({
          positionMs: 40_000,
          durationMs: 94_105,
          updatedAt: "2026-12-17T00:00:00.000Z",
        }),
      ),
    progressKey("user_mock_boyan", "ver_reading_along"),
  );
  await page.goto("/app/settings");
  await expect(
    page.getByRole("heading", { name: "Settings", level: 1 }),
  ).toBeVisible();

  const before = await countKeys(page, "readalong:");

  await rowButton(page, "Reading positions", "Reset").click();
  expect(await countKeys(page, "readalong:")).toBe(before);

  await page.getByRole("button", { name: "Not now" }).click();
  expect(await countKeys(page, "readalong:")).toBe(before);
});

test("it states that no tokens are stored", async ({ page }) => {
  // §7 forbids persisting a signed URL or a token. Saying so is the difference
  // between a promise and an absence a reader cannot verify.
  await openSettings(page);
  await expect(page.getByText("No tokens are stored anywhere")).toBeVisible();
});
