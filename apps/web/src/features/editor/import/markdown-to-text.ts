import type { Root, RootContent, TableRow } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

/**
 * Markdown → the plain text that will be read aloud.
 *
 * **Through a real AST, never regex** (D042). Nested emphasis, a link inside a
 * list item inside a quote, a table cell containing code — a regex gets some of
 * those right and silently mangles the rest, and what it mangles ends up
 * synthesized. The parse is `remark-parse` with GFM and frontmatter
 * recognition, walked in source order.
 *
 * Two rules that are not negotiable:
 *
 *  - **Nothing is fetched or executed.** A link contributes its label; an image
 *    contributes its alt text; neither URL is ever followed. That is a product
 *    rule and also what keeps phase 1's offline guarantee intact when someone
 *    imports a Markdown file full of image links.
 *  - **Nothing is dropped silently.** Fenced code, raw HTML and frontmatter are
 *    omitted — they are not prose and reading them aloud is useless — but each
 *    omission is reported as a warning the editor shows. A conversion that
 *    quietly discards half a document is how text stops matching what the author
 *    thinks they are synthesizing.
 *
 * Source: FEATURE_ARCHITECTURE.md §2.
 */

export type ConversionWarningCode =
  | "CODE_BLOCK_OMITTED"
  | "HTML_OMITTED"
  | "FRONTMATTER_OMITTED"
  | "IMAGE_WITHOUT_ALT"
  | "TABLE_FLATTENED"
  | "FOOTNOTE_MOVED"
  | "BARE_URL_OMITTED"
  | "TASK_STATE_OMITTED";

export type ConversionWarning = {
  code: ConversionWarningCode;
  /** How many times it happened, so the editor can say "3 code blocks". */
  count: number;
};

export type MarkdownConversion = {
  text: string;
  /** From the first top-level heading, when there is one. */
  title: string | null;
  warnings: ConversionWarning[];
};

/** A paragraph-level chunk of output, joined with blank lines at the end. */
type Block = string;

/** `<!-- … -->`, which carries nothing a listener could hear. */
const isHtmlComment = (value: string): boolean =>
  value.trimStart().startsWith("<!--");

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  // Recognized so that frontmatter parses as frontmatter and can be *reported*
  // as omitted. Without this plugin a `---` block is parsed as a thematic break
  // plus a heading, and the metadata is silently read aloud as prose.
  .use(remarkFrontmatter, ["yaml", "toml"]);

export const convertMarkdownToText = (markdown: string): MarkdownConversion => {
  const tally = new Map<ConversionWarningCode, number>();
  const warn = (code: ConversionWarningCode) =>
    tally.set(code, (tally.get(code) ?? 0) + 1);

  const tree = processor.parse(markdown) as Root;

  let title: string | null = null;

  /**
   * Inline content as a single line.
   *
   * Emphasis and strong contribute their text without markers — the words are
   * what gets spoken, and asterisks would be read as asterisks by some voices.
   * Inline code keeps its text for the same reason.
   */
  const inline = (nodes: RootContent[]): string =>
    nodes
      .map((node): string => {
        switch (node.type) {
          case "text":
            return node.value;
          case "inlineCode":
            return node.value;
          case "emphasis":
          case "strong":
          case "delete":
            return inline(node.children as RootContent[]);
          case "link":
          case "linkReference": {
            // The label, never the URL. Reading a URL aloud is noise, and
            // following one is forbidden.
            const label = inline(node.children as RootContent[]);

            // An autolink — `<https://example.com>`, or with GFM a bare
            // `https://example.com` — parses as a link whose only child is a
            // text node holding the URL itself. Returning the label verbatim
            // therefore leaked the URL into the spoken text, against this
            // module's own rule: a README full of bare links would be read out
            // character by character, and billed that way.
            const url = "url" in node ? String(node.url) : "";
            if (url.length > 0 && label.trim() === url.trim()) {
              warn("BARE_URL_OMITTED");
              return "";
            }
            return label;
          }
          case "image":
          case "imageReference": {
            const alt = "alt" in node ? (node.alt ?? "") : "";
            if (alt.trim().length === 0) {
              warn("IMAGE_WITHOUT_ALT");
              return "";
            }
            return alt;
          }
          case "break":
            return "\n";
          case "html":
            // A comment was never going to be read aloud and is invisible in
            // the source, so reporting it is the noise this module's warning
            // list exists to avoid.
            if (!isHtmlComment(node.value)) warn("HTML_OMITTED");
            return "";
          case "footnoteReference":
            warn("FOOTNOTE_MOVED");
            return "";
          default:
            return "children" in node
              ? inline(node.children as RootContent[])
              : "";
        }
      })
      .join("");

  /**
   * A table becomes one labelled line per row, so a voice reading it says
   * "Region: EMEA. Revenue: 4.2m" rather than a stream of bare values whose
   * column nobody can recover. The header row supplies the labels; a table
   * without one falls back to positional output.
   */
  const flattenTable = (rows: TableRow[]): Block[] => {
    if (rows.length === 0) return [];
    warn("TABLE_FLATTENED");

    const [headerRow, ...bodyRows] = rows;
    const headers = headerRow.children.map((cell) =>
      inline(cell.children as RootContent[]).trim(),
    );

    if (bodyRows.length === 0) return [headers.join(". ")];

    return bodyRows.map((row) =>
      row.children
        .map((cell, index) => {
          const value = inline(cell.children as RootContent[]).trim();
          const label = headers[index] ?? "";
          if (value.length === 0) return "";
          return label.length > 0 ? `${label}: ${value}` : value;
        })
        .filter((part) => part.length > 0)
        .join(". "),
    );
  };

  const blocksOf = (
    nodes: RootContent[],
    depth = 0,
    parentOrdinals: readonly number[] = [],
  ): Block[] =>
    nodes.flatMap((node): Block[] => {
      // Frontmatter, handled before the switch because `@types/mdast` has
      // `yaml` in its node union but not `toml` — `remark-frontmatter` adds
      // that one, and its type augmentation lives in a package that is only a
      // transitive dependency here. Matching the string is cheaper than pulling
      // a package in for types alone, and it has to be matched *somewhere*:
      // left to the fall-through below, TOML frontmatter would be dropped with
      // no warning, which is the one thing this module must never do.
      if (node.type === "yaml" || (node.type as string) === "toml") {
        warn("FRONTMATTER_OMITTED");
        return [];
      }

      switch (node.type) {
        case "heading": {
          const heading = inline(node.children as RootContent[]).trim();
          // The first top-level heading becomes the title candidate, and is
          // kept in the body too — removing it would change the text the author
          // reviewed in the preview.
          if (title === null && node.depth === 1 && heading.length > 0) {
            title = heading;
          }
          return heading.length > 0 ? [heading] : [];
        }

        case "paragraph": {
          const paragraph = inline(node.children as RootContent[]).trim();
          return paragraph.length > 0 ? [paragraph] : [];
        }

        case "blockquote":
          return blocksOf(node.children as RootContent[], depth + 1);

        case "list":
          return node.children.flatMap((item, index) => {
            // Numbered lists keep their ordering, because in a procedure the
            // number carries meaning that "the third thing I said" does not.
            //
            // Nested ones carry the whole path — 2.1, 2.2 — rather than
            // restarting at 1. Restarting rendered a four-step procedure as
            // "1, 1, 2, 2" with nothing to say which level each belonged to,
            // which is worse than no numbering. This ordinal path is what
            // `depth` was threaded for and never used.
            const ordinals = node.ordered
              ? [...parentOrdinals, (node.start ?? 1) + index]
              : parentOrdinals;

            const inner = blocksOf(
              item.children as RootContent[],
              depth + 1,
              ordinals,
            );
            if (inner.length === 0) return [];

            // A GFM task list carries its tick in `checked`, which the text
            // does not. There is no honest way to speak it without inventing a
            // word, so it is dropped — and reported, because this module does
            // not drop things quietly.
            if (item.checked === true || item.checked === false) {
              warn("TASK_STATE_OMITTED");
            }

            const marker =
              node.ordered && ordinals.length > 0
                ? `${ordinals.join(".")}. `
                : "";
            const [first, ...rest] = inner;
            return [`${marker}${first}`, ...rest];
          });

        case "table":
          return flattenTable(node.children);

        case "code":
          // Not prose. Reading a shell script aloud is useless, and leaving it
          // in would consume synthesis budget to do it.
          warn("CODE_BLOCK_OMITTED");
          return [];

        case "html":
          if (!isHtmlComment(node.value)) warn("HTML_OMITTED");
          return [];

        case "footnoteDefinition": {
          // Kept, but as its own block at the position it was defined — the
          // reader has no way to voice a superscript jump.
          const inner = blocksOf(node.children as RootContent[], depth + 1);
          return inner;
        }

        case "thematicBreak":
          return [];

        default:
          return "children" in node
            ? blocksOf(node.children as RootContent[], depth + 1)
            : [];
      }
    });

  const text = blocksOf(tree.children).join("\n\n");

  const warnings: ConversionWarning[] = [...tally.entries()].map(
    ([code, count]) => ({ code, count }),
  );

  return { text, title, warnings };
};

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** Message for one warning. Beside the rule, so the wording cannot drift. */
export const describeWarning = (warning: ConversionWarning): string => {
  switch (warning.code) {
    case "CODE_BLOCK_OMITTED":
      return `${plural(warning.count, "code block was", "code blocks were")} left out — code does not read aloud usefully.`;
    case "HTML_OMITTED":
      return `${plural(warning.count, "piece", "pieces")} of raw HTML ${warning.count === 1 ? "was" : "were"} left out.`;
    case "FRONTMATTER_OMITTED":
      return "The metadata block at the top of the file was left out.";
    case "IMAGE_WITHOUT_ALT":
      return `${plural(warning.count, "image has", "images have")} no alt text, so ${warning.count === 1 ? "it contributes" : "they contribute"} nothing to the reading.`;
    case "TABLE_FLATTENED":
      return `${plural(warning.count, "table was", "tables were")} flattened to one labelled line per row.`;
    case "FOOTNOTE_MOVED":
      return `${plural(warning.count, "footnote marker was", "footnote markers were")} removed; the footnote text stays where it was defined.`;
    case "BARE_URL_OMITTED":
      return `${plural(warning.count, "bare web address was", "bare web addresses were")} left out — a URL read aloud is unintelligible, and would be billed per character.`;
    case "TASK_STATE_OMITTED":
      return `${plural(warning.count, "checklist item", "checklist items")} lost ${warning.count === 1 ? "its" : "their"} ticked or unticked state; only the text is kept.`;
  }
};
