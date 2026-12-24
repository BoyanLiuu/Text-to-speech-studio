import type { SpeechMark } from "@readalong/shared/reader";

/**
 * What a speech provider is, behind the interface Polly implements at M10.
 *
 * Two methods, not one, because §3 makes the two stages independent: "two
 * requests with same exact text, engine, voice, language", each billed, either
 * able to fail alone. A port returning both at once would make the AUDIO stage's
 * success depend on the MARKS call, which is precisely the coupling PARTIAL
 * exists to avoid.
 *
 * The local adapter pays for that honesty twice over — it synthesizes the text
 * once per stage — and that is the right trade. `say` is deterministic for the
 * same text and voice, so the two passes agree; a cache between them would be an
 * optimisation that makes the two stages share a failure.
 */

export type SynthesisRequest = {
  /** Canonical text, exactly as the snapshot holds it. */
  readonly text: string;
  readonly voiceId: string;
  readonly languageCode: string;
};

export type SynthesizedAudio = {
  readonly bytes: Uint8Array;
  /**
   * The real container extension, because the asset type does not carry one.
   * `m4a` from the local provider, `mp3` from Polly. The reader resolves format
   * from the path for exactly this reason.
   */
  readonly extension: string;
  /** Measured from the encoded output, never estimated. */
  readonly durationMs: number;
};

export type SpeechProvider = {
  /** Named in diagnostics and written to the version, never a secret. */
  readonly engine: string;

  /**
   * Why this provider cannot run here, or `null` if it can.
   *
   * Checked before a stage is claimed rather than discovered mid-synthesis: a
   * provider that cannot work on this machine must not take a stage out of
   * PENDING, spend a reservation and fail it. The local one answers a reason on
   * anything but macOS.
   */
  unavailableReason(): Promise<string | null>;

  /**
   * Whether an attempt interrupted mid-flight can simply be run again.
   *
   * The sweep's only question, and it is a property of the provider rather than
   * of the stage. FEATURE_ARCHITECTURE.md §3 is firm for a paid provider:
   * "crash after paid call before persisting outcome is inherently ambiguous; no
   * exactly-once claim or blind repeat", and §5 adds "do not release reservations
   * merely because local timeout elapsed". A killed worker may have left a Polly
   * task running and billable, and nothing local can tell.
   *
   * None of that is true of a free, in-process provider. There is no external
   * party that might have done work, so the evidence is not insufficient — it is
   * complete, and the honest recovery is to redo the attempt at the cost of some
   * CPU. Polly's adapter answers `false` at M10 and its stale claims become
   * NEEDS_RECONCILIATION instead.
   */
  readonly interruptedAttemptIsSafeToRedo: boolean;

  synthesizeAudio(request: SynthesisRequest): Promise<SynthesizedAudio>;

  /**
   * Word and sentence marks over the request's exact text.
   *
   * Byte offsets into that text, and times that were **measured**. §1 forbids
   * attaching mismatching marks to arbitrary text as if they were real
   * synthesis, so a provider that cannot measure must fail rather than
   * interpolate — a plausible-looking timing is the one defect the reader cannot
   * survive, because its whole job is being right about time.
   */
  synthesizeMarks(request: SynthesisRequest): Promise<readonly SpeechMark[]>;
};
