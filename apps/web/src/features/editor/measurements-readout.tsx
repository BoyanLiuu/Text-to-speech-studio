import type { TextMeasurements } from "@readalong/shared/text";
import { TEXT } from "@readalong/shared/limits";
import { cn } from "cn";

/**
 * The live character count, and the two numbers underneath it that a plain
 * counter hides.
 *
 * Showing all three is not pedantry. Characters is what the person means;
 * **UTF-8 bytes is the limit multilingual text actually hits first** — 100 000
 * CJK characters are 300 000 bytes, so a Japanese document is refused at a
 * third of the character limit — and UTF-16 length is the number JavaScript
 * would have given you for free and which is wrong for both purposes.
 *
 * A reader who never looks at the second line loses nothing. A reader whose
 * document was refused needs it to understand why.
 */
export const MeasurementsReadout = ({
  id,
  measurements,
  approximate = false,
  stale = false,
  className,
}: {
  id?: string;
  measurements: TextMeasurements;
  /** The text could not be normalized, so these describe the raw input. */
  approximate?: boolean;
  /** Recounting — the deferred copy is behind the textarea. */
  stale?: boolean;
  className?: string;
}) => {
  const { codePointCount, utf8ByteCount, utf16Length } = measurements;
  const nearCharLimit = codePointCount > TEXT.maxNormalizedCodePoints * 0.9;
  const nearByteLimit = utf8ByteCount > TEXT.maxNormalizedUtf8Bytes * 0.9;

  return (
    <div
      id={id}
      className={cn(
        "space-y-0.5 text-xs tabular-nums transition-opacity",
        stale && "opacity-60",
        className,
      )}
      aria-busy={stale}
    >
      <p className={cn(nearCharLimit && "text-destructive font-medium")}>
        {approximate ? "about " : null}
        {codePointCount.toLocaleString()} /{" "}
        {TEXT.maxNormalizedCodePoints.toLocaleString()} characters
      </p>
      {approximate ? (
        <p className="text-muted-foreground">
          Approximate — the counts settle once the invalid characters are
          removed.
        </p>
      ) : null}
      <p
        className={cn(
          "text-muted-foreground",
          nearByteLimit && "text-destructive font-medium",
        )}
      >
        {utf8ByteCount.toLocaleString()} /{" "}
        {TEXT.maxNormalizedUtf8Bytes.toLocaleString()} bytes
        {utf8ByteCount !== codePointCount
          ? " · non-Latin text uses more"
          : null}
      </p>
      {utf16Length !== codePointCount ? (
        <p className="text-muted-foreground">
          {utf16Length.toLocaleString()} UTF-16 units — emoji and some scripts
          count as two
        </p>
      ) : null}
    </div>
  );
};
