/**
 * The one `Range` form a media element actually sends.
 *
 * `bytes=start-end`, `bytes=start-`, and `bytes=-suffix`. Multipart ranges and
 * multiple comma-separated ranges are **not** supported and are answered as if
 * no range was asked for, which RFC 9110 permits: a server may ignore a range it
 * does not understand and send the whole representation. Implementing
 * `multipart/byteranges` for a browser that never requests it would be code
 * nothing exercises, in the layer that hands out file contents.
 *
 * Returns `unsatisfiable` rather than throwing, because the protocol gives that
 * its own status — 416 with a `Content-Range` saying how long the thing really
 * is — and treating it as a parse failure would serve the whole file to a client
 * that asked for a byte past its end.
 */

export type RangeRequest =
  | { readonly kind: "whole" }
  | { readonly kind: "unsatisfiable" }
  | { readonly kind: "partial"; readonly start: number; readonly end: number };

/** `end` is inclusive, as in the header and in `AssetStore.openRange`. */
export const parseRange = (
  header: string | null,
  size: number,
): RangeRequest => {
  if (header === null) return { kind: "whole" };

  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  if (match === null) return { kind: "whole" };

  const [, rawStart, rawEnd] = match;
  // A size of zero cannot satisfy any range. The asset table forbids it, so this
  // is only reachable for a file truncated behind the row's back.
  if (size === 0) return { kind: "unsatisfiable" };

  // `bytes=-500` means the LAST 500 bytes, not "from 0 to 500". Getting this
  // backwards serves the beginning of a recording to a player seeking its end,
  // which sounds like a corrupt file rather than a bug.
  if (rawStart === "") {
    if (rawEnd === "" || rawEnd === undefined) return { kind: "whole" };
    const suffix = Number(rawEnd);
    if (suffix === 0) return { kind: "unsatisfiable" };
    return {
      kind: "partial",
      start: Math.max(0, size - suffix),
      end: size - 1,
    };
  }

  const start = Number(rawStart);
  if (start >= size) return { kind: "unsatisfiable" };

  // An open-ended range runs to the last byte; an explicit end past the last byte
  // is clamped rather than refused, which is what RFC 9110 requires.
  const end =
    rawEnd === "" || rawEnd === undefined
      ? size - 1
      : Math.min(Number(rawEnd), size - 1);

  if (end < start) return { kind: "unsatisfiable" };
  return { kind: "partial", start, end };
};
