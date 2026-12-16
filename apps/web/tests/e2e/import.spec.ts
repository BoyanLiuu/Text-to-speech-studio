import { expect, test, type Page } from "@playwright/test";
import { SESSION_KEY } from "../../src/mocks/keys";

/**
 * The two editor states USER_FLOWS.md §8 still needed: **import warning** and
 * **unsaved replacement**. With these, all six are covered.
 *
 * The conversion itself is unit-tested in `markdown-to-text.test.ts`, where
 * every node type is cheap to exercise. What these cover is the flow — picking
 * a file, being told what was dropped, and being asked before work is
 * discarded.
 */

const signInAs = (page: Page, identityKey: "boyan" | "reader") =>
  page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, identityKey] as const,
  );

const openEditor = async (page: Page) => {
  await signInAs(page, "boyan");
  await page.goto("/app/new", { waitUntil: "networkidle" });
  await expect(
    page.getByRole("heading", { name: "New reading", level: 1 }),
  ).toBeVisible();
};

const importFile = (page: Page, name: string, contents: string) =>
  page.locator('input[type="file"]').setInputFiles({
    name,
    mimeType: name.endsWith(".md") ? "text/markdown" : "text/plain",
    buffer: Buffer.from(contents, "utf-8"),
  });

test("a .txt file lands in the editor with the filename as the title", async ({
  page,
}) => {
  await openEditor(page);
  await importFile(page, "quiet-harbour.txt", "The tide went out at dawn.");

  await expect(page.getByLabel("Text")).toHaveValue(
    "The tide went out at dawn.",
  );
  await expect(page.getByLabel("Title")).toHaveValue("quiet harbour");
  // Plain text has nothing to drop, so nothing is reported. A warning panel
  // that always appears is one people learn to ignore.
  await expect(page.getByText("Some of the file was not kept")).toHaveCount(0);
});

test("a .md file is converted, and what was dropped is listed", async ({
  page,
}) => {
  await openEditor(page);

  await importFile(
    page,
    "notes.md",
    [
      "---",
      "author: Someone",
      "---",
      "",
      "# Real Title",
      "",
      "Some **bold** prose with [a link](https://example.com/secret).",
      "",
      "```js",
      "const secret = 1;",
      "```",
    ].join("\n"),
  );

  // The heading beats the filename.
  await expect(page.getByLabel("Title")).toHaveValue("Real Title");

  // `toHaveValue` auto-retries; `inputValue()` below reads once and does not.
  // The import handler is async, so the retrying assertion has to come first or
  // the read races it and sees an empty textarea.
  await expect(page.getByLabel("Text")).toHaveValue(/Some bold prose/);
  const text = await page.getByLabel("Text").inputValue();
  expect(text).toContain("Some bold prose with a link.");
  // Never the URL, and never the code.
  expect(text).not.toContain("example.com");
  expect(text).not.toContain("const secret");
  expect(text).not.toContain("author: Someone");

  await expect(page.getByText("Some of the file was not kept")).toBeVisible();
  await expect(page.getByText(/1 code block was left out/)).toBeVisible();
  await expect(page.getByText(/metadata block/)).toBeVisible();
});

test("importing over existing text asks first", async ({ page }) => {
  // The one editor state that is about losing work rather than being refused.
  // The text in the editor is saved nowhere, so replacing it silently destroys
  // it.
  await openEditor(page);
  await page.getByLabel("Text").fill("Something I was already writing.");

  await importFile(page, "other.txt", "Replacement text.");

  await expect(page.getByText("Replace what is in the editor?")).toBeVisible();
  // Nothing has changed yet.
  await expect(page.getByLabel("Text")).toHaveValue(
    "Something I was already writing.",
  );

  await page.getByRole("button", { name: "Keep what I have" }).click();
  await expect(page.getByLabel("Text")).toHaveValue(
    "Something I was already writing.",
  );
  await expect(page.getByText("Replace what is in the editor?")).toHaveCount(0);

  // And the other way: import again and accept.
  await importFile(page, "other.txt", "Replacement text.");
  await page.getByRole("button", { name: "Replace it" }).click();
  await expect(page.getByLabel("Text")).toHaveValue("Replacement text.");
});

test("importing into an empty editor does not ask", async ({ page }) => {
  // There is nothing to lose, so a confirmation would be a prompt for nothing.
  await openEditor(page);
  await importFile(page, "fresh.txt", "Straight in.");

  await expect(page.getByLabel("Text")).toHaveValue("Straight in.");
  await expect(page.getByText("Replace what is in the editor?")).toHaveCount(0);
});

test("importing over a standing draft offer asks first", async ({ page }) => {
  // The data-loss bug review found. Both fields are empty while a draft is on
  // offer, so a fields-only check let the import apply with no prompt — and
  // applying it dismissed the banner, taking the only route to Restore with it,
  // then overwrote the stored draft 600 ms later. A standing offer IS work.
  await openEditor(page);
  await page.getByLabel("Title").fill("Earlier session");
  await page.getByLabel("Text").fill("Text I want to keep.");
  await page.waitForTimeout(1_000);

  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByText("Unsaved draft from this device")).toBeVisible();

  await importFile(page, "incoming.txt", "Something else entirely.");

  // Asked, not applied.
  await expect(page.getByText("Replace what is in the editor?")).toBeVisible();
  await expect(page.getByText(/only copy of it/)).toBeVisible();
  await expect(page.getByLabel("Text")).toHaveValue("");

  // Declining leaves the draft recoverable.
  await page.getByRole("button", { name: "Keep what I have" }).click();
  await page.getByRole("button", { name: "Restore it" }).click();
  await expect(page.getByLabel("Text")).toHaveValue("Text I want to keep.");
});

test("a rejected file dismisses a prompt left by an earlier one", async ({
  page,
}) => {
  // Otherwise the rejection and the earlier file's "Replace what is in the
  // editor?" show together, and "Replace it" reads as confirming the file the
  // user was just told had failed — while applying a different one.
  await openEditor(page);
  await page.getByLabel("Text").fill("Existing text.");

  await importFile(page, "first.txt", "Replacement.");
  await expect(page.getByText("Replace what is in the editor?")).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles({
    name: "book.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4", "utf-8"),
  });

  await expect(page.getByText("That file could not be imported")).toBeVisible();
  await expect(page.getByText("Replace what is in the editor?")).toHaveCount(0);
  await expect(page.getByLabel("Text")).toHaveValue("Existing text.");
});

test("a file that is not UTF-8 is refused with a reason", async ({ page }) => {
  // The silent failure this prevents: the default decoder replaces unreadable
  // bytes with U+FFFD and reports nothing, so a Windows-1252 document would
  // import full of replacement characters and get synthesized that way.
  await openEditor(page);

  await page.locator('input[type="file"]').setInputFiles({
    name: "cp1252.txt",
    mimeType: "text/plain",
    // cp1252 smart quotes, which are not valid UTF-8.
    buffer: Buffer.from([0x48, 0x93, 0x69, 0x94]),
  });

  await expect(page.getByText("That file could not be imported")).toBeVisible();
  await expect(page.getByText(/not valid UTF-8/)).toBeVisible();
  await expect(page.getByLabel("Text")).toHaveValue("");
});

test("an unsupported file type is refused before anything is read", async ({
  page,
}) => {
  await openEditor(page);

  await page.locator('input[type="file"]').setInputFiles({
    name: "book.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4", "utf-8"),
  });

  await expect(page.getByText("That file could not be imported")).toBeVisible();
  await expect(page.getByText(/\.pdf files are not supported/)).toBeVisible();
});

test("an imported markdown file still makes no external request", async ({
  page,
}) => {
  // The offline guarantee, against the input most likely to break it: a
  // document full of remote images and links. Nothing may be fetched, and the
  // converter contributes alt text and labels only.
  const attempts: string[] = [];
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (
      url.origin !== "http://localhost:3043" &&
      url.protocol.startsWith("http")
    ) {
      attempts.push(url.href);
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });

  await openEditor(page);
  await importFile(
    page,
    "linky.md",
    [
      "![A harbour at dawn](https://cdn.example.com/harbour.png)",
      "",
      "Read [the full piece](https://example.com/piece).",
    ].join("\n"),
  );

  // Retrying assertion first — see the note in the markdown test above.
  await expect(page.getByLabel("Text")).toHaveValue(/A harbour at dawn/);
  const text = await page.getByLabel("Text").inputValue();
  expect(text).toContain("the full piece");
  expect(text).not.toContain("example.com");

  expect(
    attempts,
    `Importing a markdown file must fetch nothing. Blocked:\n${attempts.join("\n")}`,
  ).toEqual([]);
});
