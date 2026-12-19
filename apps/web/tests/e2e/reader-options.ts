import { expect, type Page } from "@playwright/test";

/**
 * Open the reader's options panel.
 *
 * Downloads and reading preferences were two sections at the foot of the reader
 * and are now one right-hand panel behind a sticky trigger, so every test that
 * touches an export button or a preference has to open it first. Shared by the
 * three specs that do rather than copied into each, because the trigger's
 * accessible name is one string and three copies of it is three things to
 * forget when it changes.
 */
export const openReaderOptions = async (page: Page): Promise<void> => {
  await page
    .getByRole("button", { name: "Downloads and reading preferences" })
    .click();
  // The panel animates in. Waiting for a control inside it is waiting for that
  // to finish; without it the first interaction lands on a moving target.
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByLabel("Highlight the word")).toBeVisible();
};

/**
 * Close it again.
 *
 * Needed wherever the assertion is about the document rather than the panel:
 * the panel is modal, so the text and the player sit behind an overlay that
 * takes the clicks and hides what is being checked.
 */
export const closeReaderOptions = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
};
