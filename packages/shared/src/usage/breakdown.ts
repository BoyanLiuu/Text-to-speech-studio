import type { AudioVersion } from "../contracts/index.ts";

/**
 * Where the storage went, and what is safe to remove.
 *
 * FEATURE_ARCHITECTURE.md §4 asks for a "storage breakdown" and "cleanup
 * recommendations", and D023 says what the page is for: *can I generate right
 * now, and if not what do I delete*. Not what was spent in October. So this
 * answers in the order a reader needs — biggest first, with the part of each
 * document that is no longer current separated out, because that is the part
 * worth deleting.
 *
 * Every byte is summed from the version records themselves. A table keyed by
 * document is how the usage figure came to disagree with the library twice
 * before: deleting one recording of two freed nothing on the page while the
 * document showed half the bytes gone.
 *
 * **What this cannot see yet.** "Outdated" is a stored flag, and in phase 1
 * nothing recomputes it: a document's text is written once at creation and there
 * is no endpoint that edits it, so no recording can *become* outdated through
 * use. Only the seed fixtures carry the flag. The figures here are therefore
 * correct about what exists and cannot help the reader D023 describes — the one
 * who edited a document and wants the superseded audio gone — until M05 gives
 * text an edit path and the flag something to react to. The page says so rather
 * than implying it sees more.
 */

export type DocumentStorage = {
  readonly documentId: string;
  readonly title: string;
  readonly versionCount: number;
  readonly bytes: number;
  /**
   * Bytes held by recordings whose snapshot is no longer the document's text.
   *
   * Separated because this is the honest cleanup recommendation: an outdated
   * recording still plays against its own snapshot (D011), so it is not
   * *useless* — but it is the thing a reader short of space meant to delete, and
   * it is the only category this page can recommend without guessing.
   */
  readonly outdatedBytes: number;
  readonly outdatedVersionCount: number;
  /** Set while removal is in flight. §4 releases quota only once confirmed. */
  readonly deletingBytes: number;
  /**
   * Outdated **and** not already being removed.
   *
   * Tracked rather than computed as `outdatedBytes - deletingBytes`, which goes
   * negative the moment a *current* recording is the one being deleted — the two
   * sets overlap in only one direction and subtracting them assumes otherwise.
   */
  readonly reclaimableBytes: number;
  /**
   * The recordings a cleanup would remove.
   *
   * Carried rather than left for the caller to re-derive. The page offers "free
   * 4 MB", and an offer whose button cannot name what it deletes is either a
   * navigation pretending to be an action or a second pass over the versions
   * that may disagree with the figure beside it.
   */
  readonly reclaimableVersionIds: readonly string[];
  /**
   * Whether a recording would remain after reclaiming this document's bytes.
   *
   * The confirmation says "the current recording stays", and for a document
   * whose *only* recording is outdated that is false — a seeded state, not a
   * hypothetical: "Release notes — draft 3" has one recording and it is marked
   * outdated. A destructive prompt that misstates what survives is the one piece
   * of copy that has to be exact.
   */
  readonly keepsARecording: boolean;
};

export type StorageBreakdown = {
  readonly documents: readonly DocumentStorage[];
  /**
   * Versions whose document no longer exists.
   *
   * §4: "never pretend bytes do not exist". An orphan occupies space and cannot
   * be reached through the library, so the usage page is the only place it can
   * be seen or removed.
   */
  readonly orphanedBytes: number;
  readonly orphanedVersionIds: readonly string[];
  /**
   * Orphans not already being removed.
   *
   * Separated for the same reason the per-document figures are: `orphanedBytes`
   * counted every orphan, including ones whose removal was already in flight, so
   * the "could be freed" headline promised bytes that were leaving anyway and
   * the "Remove N" button offered to delete them again.
   */
  readonly reclaimableOrphanBytes: number;
  readonly reclaimableOrphanIds: readonly string[];
  /** Everything above, so a caller cannot sum it differently. */
  readonly totalBytes: number;
};

export const deriveStorageBreakdown = (
  /**
   * Only what this needs: an id and a title.
   *
   * Narrower than `DocumentSummary` on purpose, which widens what a caller may
   * pass. The sole use of these is the `id → title` map below, and asking for a
   * full summary made the real `/usage/detail` read every document through the
   * library's lateral joins — a per-document `latestVersion`, language set and
   * recording count, all computed and discarded — on the one page that already
   * reads every version row. A `DocumentSummary[]` still satisfies it, so the
   * mock passes what it has.
   */
  documents: readonly { id: string; title: string }[],
  versions: readonly AudioVersion[],
): StorageBreakdown => {
  const byDocument = new Map<string, DocumentStorage>();
  const titles = new Map(documents.map((d) => [d.id, d.title]));

  let orphanedBytes = 0;
  const orphanedVersionIds: string[] = [];
  let reclaimableOrphanBytes = 0;
  const reclaimableOrphanIds: string[] = [];
  let totalBytes = 0;

  for (const version of versions) {
    totalBytes += version.sizeBytes;

    const title = titles.get(version.documentId);
    if (title === undefined) {
      orphanedBytes += version.sizeBytes;
      orphanedVersionIds.push(version.id);
      if (!version.deleting) {
        reclaimableOrphanBytes += version.sizeBytes;
        reclaimableOrphanIds.push(version.id);
      }
      continue;
    }

    const current = byDocument.get(version.documentId) ?? {
      documentId: version.documentId,
      title,
      versionCount: 0,
      bytes: 0,
      outdatedBytes: 0,
      outdatedVersionCount: 0,
      deletingBytes: 0,
      reclaimableBytes: 0,
      reclaimableVersionIds: [],
      keepsARecording: false,
    };

    byDocument.set(version.documentId, {
      ...current,
      versionCount: current.versionCount + 1,
      bytes: current.bytes + version.sizeBytes,
      outdatedBytes:
        current.outdatedBytes +
        (version.compatibility === "OUTDATED" ? version.sizeBytes : 0),
      outdatedVersionCount:
        current.outdatedVersionCount +
        (version.compatibility === "OUTDATED" ? 1 : 0),
      deletingBytes:
        current.deletingBytes + (version.deleting ? version.sizeBytes : 0),
      reclaimableBytes:
        current.reclaimableBytes +
        (version.compatibility === "OUTDATED" && !version.deleting
          ? version.sizeBytes
          : 0),
      reclaimableVersionIds:
        version.compatibility === "OUTDATED" && !version.deleting
          ? [...current.reclaimableVersionIds, version.id]
          : current.reclaimableVersionIds,
      keepsARecording:
        current.keepsARecording || version.compatibility === "CURRENT",
    });
  }

  return {
    // Largest first: the question is what to delete, and the answer is almost
    // always at the top. Ties broken by title so the order is stable across
    // reloads — a list that reorders itself is one you cannot work through.
    documents: [...byDocument.values()].sort(
      (a, b) => b.bytes - a.bytes || a.title.localeCompare(b.title),
    ),
    orphanedBytes,
    orphanedVersionIds,
    reclaimableOrphanBytes,
    reclaimableOrphanIds,
    totalBytes,
  };
};

/**
 * How much removing every outdated recording would free.
 *
 * Offered as one figure because the alternative — asking a reader to work out
 * which of nine documents to open — is the work this page exists to save. A
 * recording still being removed is excluded: its bytes are already spoken for
 * and counting them twice would promise space that is on its way out anyway.
 */
export const reclaimableBytes = (breakdown: StorageBreakdown): number =>
  breakdown.documents.reduce(
    (total, document) => total + document.reclaimableBytes,
    0,
  ) + breakdown.reclaimableOrphanBytes;
