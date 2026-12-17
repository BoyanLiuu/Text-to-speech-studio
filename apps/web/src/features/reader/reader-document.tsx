"use client";

import type { Paragraph } from "@readalong/shared/reader";
import { memo } from "react";

/**
 * The text being read. Mounts once and never re-renders while playing.
 *
 * `memo` with primitive-only props is the enforcement of §5's "no per-word React
 * rendering in the primary path". The highlights are painted over this by
 * `highlight-painter`; nothing about the active word reaches this component, so
 * there is nothing that could make it reconcile sixty times a second.
 *
 * Each paragraph must render as **exactly one text node** — no nested elements,
 * no interpolation that React would split — because the highlight ranges address
 * `firstChild` by offset. That is the contract between this file and
 * `resolveRange`, and it is why the text is passed as a single child.
 */

export type ReaderDocumentProps = {
  readonly paragraphs: readonly Paragraph[];
  readonly registerParagraph: (
    index: number,
    element: HTMLElement | null,
  ) => void;
  readonly onSeekToOffset: (utf16Index: number) => void;
  readonly fontScale: number;
  readonly serif: boolean;
};

export const ReaderDocument = memo(
  ({
    paragraphs,
    registerParagraph,
    onSeekToOffset,
    fontScale,
    serif,
  }: ReaderDocumentProps) => {
    /**
     * Click-to-seek.
     *
     * Resolved from the caret position rather than from a per-word element,
     * because there are no per-word elements — that is the whole point. §5 also
     * requires not hijacking selection, so this fires on `click` (after a drag has
     * resolved) and does nothing when text is selected.
     */
    const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
      const selection = window.getSelection();
      if (selection !== null && !selection.isCollapsed) return;

      const target = event.target as HTMLElement | null;
      const index = target?.dataset.paragraphIndex;
      if (index === undefined) return;

      const paragraph = paragraphs[Number(index)];
      if (paragraph === undefined) return;

      const caret = caretOffsetAt(event.clientX, event.clientY);
      if (caret === null) return;

      onSeekToOffset(paragraph.startIndex + caret);
    };

    return (
      <div
        onClick={handleClick}
        className={serif ? "font-serif" : "font-sans"}
        style={{ fontSize: `${fontScale}px`, lineHeight: 1.8 }}
      >
        {paragraphs.map((paragraph, index) => (
          <p
            key={paragraph.startIndex}
            data-paragraph-index={index}
            ref={(element) => registerParagraph(index, element)}
            className="mb-6 whitespace-pre-wrap"
          >
            {paragraph.text}
          </p>
        ))}
      </div>
    );
  },
);

/**
 * The character offset within a paragraph's text node at a screen point.
 *
 * Two APIs for one job: `caretPositionFromPoint` is the standard and
 * `caretRangeFromPoint` is WebKit's older spelling. Neither is universal, so
 * both are tried and a click simply does nothing when neither exists — seeking
 * by clicking is an enhancement, and the player's own controls are not.
 */
const caretOffsetAt = (clientX: number, clientY: number): number | null => {
  const withPosition = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };

  if (typeof withPosition.caretPositionFromPoint === "function") {
    const position = withPosition.caretPositionFromPoint(clientX, clientY);
    if (position === null || position.offsetNode.nodeType !== Node.TEXT_NODE) {
      return null;
    }
    return position.offset;
  }

  if (typeof withPosition.caretRangeFromPoint === "function") {
    const range = withPosition.caretRangeFromPoint(clientX, clientY);
    if (range === null || range.startContainer.nodeType !== Node.TEXT_NODE) {
      return null;
    }
    return range.startOffset;
  }

  return null;
};

ReaderDocument.displayName = "ReaderDocument";
