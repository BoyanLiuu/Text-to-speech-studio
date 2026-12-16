import { describe, expect, it } from "vitest";
import {
  convertMarkdownToText,
  type ConversionWarningCode,
} from "./markdown-to-text";

const convert = (markdown: string) => convertMarkdownToText(markdown);
const warningCodes = (markdown: string): ConversionWarningCode[] =>
  convert(markdown)
    .warnings.map((warning) => warning.code)
    .sort();

describe("prose is preserved", () => {
  it("keeps headings and paragraphs in source order", () => {
    expect(
      convert("# Title\n\nFirst para.\n\n## Section\n\nSecond para.").text,
    ).toBe("Title\n\nFirst para.\n\nSection\n\nSecond para.");
  });

  it("strips emphasis markers but keeps the words", () => {
    // The words are what gets spoken. Some voices read a literal asterisk, and
    // all of them would be reading punctuation the author never wrote.
    expect(convert("This is **bold** and *italic* and ~~gone~~.").text).toBe(
      "This is bold and italic and gone.",
    );
  });

  it("keeps nested emphasis", () => {
    // The case a regex gets wrong: markers inside markers.
    expect(convert("A **bold with *nested italic* inside**.").text).toBe(
      "A bold with nested italic inside.",
    );
  });

  it("keeps inline code as its text", () => {
    expect(convert("Run `pnpm check` first.").text).toBe(
      "Run pnpm check first.",
    );
  });

  it("keeps a link's label and never its URL", () => {
    // Reading a URL aloud is noise, and following one is forbidden (D042).
    expect(
      convert("See [the design record](https://example.com/secret).").text,
    ).toBe("See the design record.");
  });

  it("keeps image alt text and never the source", () => {
    expect(convert("![A quiet harbour](https://example.com/a.png)").text).toBe(
      "A quiet harbour",
    );
  });

  it("unwraps blockquotes", () => {
    expect(convert("> Quoted wisdom.\n\nPlain text.").text).toBe(
      "Quoted wisdom.\n\nPlain text.",
    );
  });

  it("preserves multilingual text and emoji", () => {
    expect(convert("# 日本語\n\nEspañol, café, 👨‍👩‍👧").text).toBe(
      "日本語\n\nEspañol, café, 👨‍👩‍👧",
    );
  });
});

describe("lists", () => {
  it("keeps numbered ordering, because the number carries meaning", () => {
    // In a procedure, "step 3" is information. A bullet loses it.
    expect(convert("1. First\n2. Second\n3. Third").text).toBe(
      "1. First\n\n2. Second\n\n3. Third",
    );
  });

  it("honours a list that does not start at one", () => {
    expect(convert("5. Fifth\n6. Sixth").text).toBe("5. Fifth\n\n6. Sixth");
  });

  it("renders bullets without a marker", () => {
    // A spoken "hyphen" before every item is noise; the pause between blocks
    // already separates them.
    expect(convert("- Alpha\n- Beta").text).toBe("Alpha\n\nBeta");
  });

  it("handles a link inside a list item inside a quote", () => {
    // Three levels of nesting, which is where hand-rolled parsing gives up.
    expect(
      convert("> - See [the docs](https://example.com)\n> - And **this**").text,
    ).toBe("See the docs\n\nAnd this");
  });
});

describe("tables", () => {
  it("flattens to one labelled line per row", () => {
    // A bare stream of values is unusable aloud — nobody can recover which
    // column a number came from. The header supplies the labels.
    const markdown = [
      "| Region | Revenue |",
      "| --- | --- |",
      "| EMEA | 4.2m |",
      "| APAC | 3.1m |",
    ].join("\n");

    expect(convert(markdown).text).toBe(
      "Region: EMEA. Revenue: 4.2m\n\nRegion: APAC. Revenue: 3.1m",
    );
    expect(warningCodes(markdown)).toContain("TABLE_FLATTENED");
  });

  it("skips empty cells rather than reading an empty label", () => {
    const markdown = ["| A | B |", "| --- | --- |", "| one |  |"].join("\n");
    expect(convert(markdown).text).toBe("A: one");
  });
});

describe("what is omitted, and reported", () => {
  it("omits fenced code and says so", () => {
    const markdown = "Before.\n\n```js\nconst x = 1;\n```\n\nAfter.";
    expect(convert(markdown).text).toBe("Before.\n\nAfter.");
    expect(warningCodes(markdown)).toEqual(["CODE_BLOCK_OMITTED"]);
  });

  it("omits raw HTML and says so", () => {
    const markdown = "Before.\n\n<div>markup</div>\n\nAfter.";
    expect(convert(markdown).text).toBe("Before.\n\nAfter.");
    expect(warningCodes(markdown)).toContain("HTML_OMITTED");
  });

  it("omits YAML frontmatter and says so", () => {
    // Without `remark-frontmatter` this parses as a thematic break plus a
    // heading, and "title: Notes" is read aloud as prose.
    const markdown = "---\ntitle: Notes\nauthor: Someone\n---\n\nThe body.";
    expect(convert(markdown).text).toBe("The body.");
    expect(warningCodes(markdown)).toEqual(["FRONTMATTER_OMITTED"]);
  });

  it("omits TOML frontmatter and says so", () => {
    // `+++` delimiters, as Hugo writes them. This is the case `@types/mdast`
    // has no node type for, so it is matched before the typed switch — left to
    // the fall-through it would be dropped with no warning at all.
    const markdown = '+++\ntitle = "Notes"\n+++\n\nThe body.';
    expect(convert(markdown).text).toBe("The body.");
    expect(warningCodes(markdown)).toEqual(["FRONTMATTER_OMITTED"]);
  });

  it("reports an image with no alt text as contributing nothing", () => {
    const markdown = "![](https://example.com/a.png)\n\nText.";
    expect(convert(markdown).text).toBe("Text.");
    expect(warningCodes(markdown)).toContain("IMAGE_WITHOUT_ALT");
  });

  it("counts repeats rather than listing them one by one", () => {
    // Three code blocks are one warning saying "3", not three warnings.
    const markdown = "```\na\n```\n\n```\nb\n```\n\n```\nc\n```";
    const warnings = convert(markdown).warnings;
    expect(warnings).toEqual([{ code: "CODE_BLOCK_OMITTED", count: 3 }]);
  });

  it("reports nothing for a document that converts cleanly", () => {
    // A warning list that is never empty trains people to ignore it.
    expect(convert("# Title\n\nJust prose.").warnings).toEqual([]);
  });
});

describe("bare URLs", () => {
  it("omits an autolink rather than reading the URL aloud", () => {
    // The bug: an autolink's only child is a text node whose value IS the URL,
    // so returning the label verbatim leaked it. A README full of bare links
    // would be read out character by character — and billed that way.
    const markdown = "See <https://example.com/x> now.";
    expect(convert(markdown).text).toBe("See  now.");
    expect(warningCodes(markdown)).toContain("BARE_URL_OMITTED");
  });

  it("omits a GFM bare link the same way", () => {
    const markdown = "Visit https://example.com/x now.";
    expect(convert(markdown).text).not.toContain("example.com");
    expect(warningCodes(markdown)).toContain("BARE_URL_OMITTED");
  });

  it("still keeps a real label", () => {
    // The fix must not swallow links that have something to say.
    const markdown = "See [the piece](https://example.com/x).";
    expect(convert(markdown).text).toBe("See the piece.");
    expect(warningCodes(markdown)).not.toContain("BARE_URL_OMITTED");
  });
});

describe("nested lists", () => {
  it("carries the ordinal path instead of restarting at one", () => {
    // The bug: nested ordered lists renumbered from their own start, so a
    // four-step procedure was read aloud as "1, 1, 2, 2" with nothing to say
    // which level each item belonged to.
    const markdown = [
      "1. First",
      "   1. Sub a",
      "   2. Sub b",
      "2. Second",
    ].join("\n");
    expect(convert(markdown).text).toBe(
      "1. First\n\n1.1. Sub a\n\n1.2. Sub b\n\n2. Second",
    );
  });

  it("leaves bullets unnumbered at every depth", () => {
    const markdown = ["- Alpha", "  - Nested", "- Beta"].join("\n");
    expect(convert(markdown).text).toBe("Alpha\n\nNested\n\nBeta");
  });
});

describe("task lists and comments", () => {
  it("reports that a checklist lost its ticks", () => {
    // The text alone cannot carry "done", and there is no honest way to speak
    // the tick — so it is dropped and said out loud, not dropped quietly.
    const markdown = "- [x] Done thing\n- [ ] Pending thing";
    expect(convert(markdown).text).toBe("Done thing\n\nPending thing");
    expect(convert(markdown).warnings).toEqual([
      { code: "TASK_STATE_OMITTED", count: 2 },
    ]);
  });

  it("does not report an HTML comment as omitted content", () => {
    // A comment is invisible in the source and was never going to be read
    // aloud. Reporting it is exactly the noise that trains people to ignore the
    // warning list.
    const markdown = "Text.\n\n<!-- a note to myself -->\n\nMore text.";
    expect(convert(markdown).text).toBe("Text.\n\nMore text.");
    expect(convert(markdown).warnings).toEqual([]);
  });

  it("still reports real HTML", () => {
    expect(warningCodes("<div>markup</div>")).toContain("HTML_OMITTED");
  });
});

describe("title", () => {
  it("takes the first level-one heading", () => {
    expect(convert("# The Real Title\n\n## Not this").title).toBe(
      "The Real Title",
    );
  });

  it("keeps the heading in the body as well", () => {
    // Removing it would change the text the author reviewed in the preview,
    // and the title field is editable anyway.
    expect(convert("# Title\n\nBody.").text).toBe("Title\n\nBody.");
  });

  it("ignores a level-two heading as a title candidate", () => {
    expect(convert("## Subheading\n\nBody.").title).toBe(null);
  });

  it("is null when there is no heading, leaving the filename to supply one", () => {
    expect(convert("Just a paragraph.").title).toBe(null);
  });
});

describe("nothing is fetched", () => {
  it("produces no network-bearing output for links and images", () => {
    // Belt and braces for the rule that keeps phase 1 offline: a Markdown file
    // full of remote images must contribute alt text and nothing else. If a URL
    // ever appears in the output, something is resolving references.
    const markdown = [
      "![Alt one](https://cdn.example.com/1.png)",
      "",
      "[Label](https://example.com/page)",
      "",
      "[ref][1]",
      "",
      "[1]: https://example.com/ref",
    ].join("\n");

    const { text } = convert(markdown);
    expect(text).not.toContain("http");
    expect(text).not.toContain("example.com");
    expect(text).toContain("Alt one");
    expect(text).toContain("Label");
  });
});
