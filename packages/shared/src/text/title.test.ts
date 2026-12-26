import { describe, expect, it } from "vitest";
import { deriveTitle } from "./title.ts";

/**
 * The default title taken from the text.
 *
 * It exists to delete a required field: you had to invent a name before the app
 * would accept your text, which is friction in the one place there should be
 * none. Everything here is about producing something that reads like a *name*
 * rather than like the opening of the document.
 */

describe("deriveTitle", () => {
  it("takes the first non-empty line", () => {
    expect(deriveTitle("\n\n  Reading Along  \n\nThe rest.")).toBe(
      "Reading Along",
    );
  });

  it("strips a Markdown heading marker", () => {
    // An imported `.md` file's first line is usually `# Something`, and a title
    // reading "# Something" is the markup leaking into the library.
    expect(deriveTitle("## Chapter two\n\nBody.")).toBe("Chapter two");
  });

  it("strips a bullet, a quote mark and a numbered-list marker", () => {
    expect(deriveTitle("- A bulleted opening")).toBe("A bulleted opening");
    expect(deriveTitle("> A quoted opening")).toBe("A quoted opening");
    expect(deriveTitle("1. A numbered opening")).toBe("A numbered opening");
  });

  it("truncates a long first line at a word boundary", () => {
    // A first line that is a whole paragraph makes a 200-character title that is
    // legal and unreadable in a library row.
    const line = "The quick brown fox jumps over the lazy dog ".repeat(4);
    const title = deriveTitle(line);
    expect(title.length).toBeLessThan(90);
    expect(title.endsWith("…")).toBe(true);
    // Cut between words, not through one.
    expect(title.slice(0, -1).endsWith(" ")).toBe(false);
    expect(line.startsWith(title.slice(0, -1))).toBe(true);
  });

  it("hard-cuts text with no spaces to cut at", () => {
    // A long URL, or a language that does not separate words. Falling back to a
    // word boundary that does not exist would return the whole line.
    const title = deriveTitle("x".repeat(200));
    expect(title.length).toBe(81);
    expect(title.endsWith("…")).toBe(true);
  });

  it("returns nothing for text with nothing in it", () => {
    // The caller keeps whatever the reader typed in that case; it must not be
    // cleared by an empty derivation.
    expect(deriveTitle("")).toBe("");
    expect(deriveTitle("\n  \n\t\n")).toBe("");
    expect(deriveTitle("###   ")).toBe("");
  });

  it("counts code points, not UTF-16 units", () => {
    // A line of astral characters would otherwise be cut at half the intended
    // length, and could be severed mid-character.
    const title = deriveTitle("😀".repeat(100));
    expect([...title].length).toBe(81);
  });
});
