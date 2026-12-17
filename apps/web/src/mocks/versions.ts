import type {
  AudioVersion,
  DocumentSummary,
} from "@readalong/shared/contracts";

/**
 * Audio versions as their own records, derived once from the document fixtures.
 *
 * Until this slice a "version" existed only as the `latestVersion` summary on a
 * document, which was enough for a list row and not enough for a page that
 * shows every recording a document has. These are the real records: one per
 * recording, each bound to the snapshot it was synthesized from.
 *
 * The snapshot binding is the point. `snapshotId` and `snapshotHash` are what
 * make "this recording no longer matches the current text" a fact about data
 * rather than a flag someone set — and what lets an outdated recording still
 * open and play against its own original text (D011).
 */

/** 8 kB per audio second; see `BYTES_PER_AUDIO_SECOND` in `fixtures.ts`. */
const BYTES_PER_AUDIO_SECOND = 8 * 1024;

export const sizeOf = (durationMs: number | null): number =>
  Math.round(((durationMs ?? 0) / 1000) * BYTES_PER_AUDIO_SECOND);

/**
 * Speaking rate, for turning a character count into a plausible duration.
 *
 * A stand-in with no authority: real durations come from the provider, which is
 * why `AudioVersion.durationMs` is nullable in the first place. It exists so a
 * recording the mock produces occupies a believable number of bytes rather than
 * zero — a generated recording that claimed no storage would make the usage
 * page disagree with the library, which is the class of bug §4 is about.
 */
const BILLED_CHARACTERS_PER_SECOND = 15;

export const estimateDurationMs = (billedCharacters: number): number =>
  Math.round((billedCharacters / BILLED_CHARACTERS_PER_SECOND) * 1000);

/**
 * A deterministic stand-in for a SHA-256, so fixtures carry a hash-shaped value
 * without this module importing WebCrypto. Real hashes come from
 * `hashCanonicalText` the moment a document is created through the editor.
 */
const fixtureHash = (seed: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  // Repeated to 64 hex characters, which is the shape every consumer validates.
  return hash.toString(16).padStart(8, "0").repeat(8);
};

const versionOf = (
  document: DocumentSummary,
  index: number,
  over: Partial<AudioVersion> = {},
): AudioVersion => {
  const latest = document.latestVersion;
  const snapshotSeed = `${document.id}:snapshot:${index}`;

  return {
    id: over.id ?? `${latest?.id ?? `ver_${document.id}`}`,
    documentId: document.id,
    snapshotId: `snap_${fixtureHash(snapshotSeed).slice(0, 10)}`,
    snapshotHash: fixtureHash(snapshotSeed),
    capability: latest?.capability ?? "UNAVAILABLE",
    compatibility: latest?.compatibility ?? "CURRENT",
    voiceId: latest?.voiceId ?? "Joanna",
    languageCode: document.languageCodes[0] ?? "en-US",
    durationMs: latest?.durationMs ?? null,
    sizeBytes: sizeOf(latest?.durationMs ?? null),
    deleting: false,
    createdAt: document.updatedAt,
    ...over,
  };
};

/**
 * Every version for one owner's documents.
 *
 * `audioVersionCount` on a document is the number this must produce. It said
 * two for `doc_meditations` while only one record existed, which is the kind of
 * fixture disagreement that shows up as a page claiming two recordings and
 * listing one.
 */
const ALTERNATE_VOICES = ["Matthew", "Joanna", "Amy", "Brian"];

export const seedVersions = (
  documents: readonly DocumentSummary[],
): AudioVersion[] =>
  documents.flatMap((document) => {
    if (document.latestVersion === null) return [];

    const current = versionOf(document, 0);
    // As many as `audioVersionCount` claims, not a hardcoded two. Returning a
    // fixed number meant a fixture declaring three recordings listed two — the
    // same count-versus-records disagreement this function's docblock was
    // written to prevent, reintroduced one line below it.
    const olderCount = Math.max(0, document.audioVersionCount - 1);

    const older = Array.from({ length: olderCount }, (_unused, offset) => {
      // Earlier recordings are outdated by definition: the document's text has
      // moved on since each was made.
      const earlier = versionOf(document, offset + 1, {
        id: `${current.id}_earlier_${offset}`,
        capability: "FULL",
        compatibility: "OUTDATED",
        voiceId:
          ALTERNATE_VOICES.find((voice) => voice !== current.voiceId) ??
          "Joanna",
        durationMs:
          current.durationMs === null
            ? null
            : Math.round(current.durationMs * (0.98 - offset * 0.02)),
        createdAt: document.createdAt,
      });
      return { ...earlier, sizeBytes: sizeOf(earlier.durationMs) };
    });

    return [current, ...older];
  });
