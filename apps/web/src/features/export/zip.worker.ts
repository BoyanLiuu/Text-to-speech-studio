/// <reference lib="webworker" />
import { zip, type Zippable } from "fflate";

/**
 * Builds the archive off the main thread.
 *
 * A worker, because deflating a megabyte of text while the reader is playing
 * drops frames, and the reader's whole claim is that it keeps time. §6 asks for
 * "one coordinator, one worker created on demand" — created on demand because a
 * worker held open for an export nobody runs is a thread and a megabyte of
 * module for nothing.
 *
 * **Compression is per entry, and the choice is not cosmetic.** §6: STORE for
 * the audio, DEFLATE for the text. MP3 and AAC are already compressed; running
 * deflate over them spends seconds of CPU to make the file very slightly larger,
 * and on a phone that is the difference between an export that completes and one
 * the reader abandons.
 *
 * The buffers arriving here are **transferred**, which means the sender no
 * longer owns them. The coordinator copies the reader's live audio before
 * transferring, because §6 is explicit that an export must never detach a buffer
 * the reader is playing from — doing so would stop playback mid-sentence with no
 * error anywhere.
 */

export type ZipRequest = {
  readonly kind: "zip";
  /** Guards against a reply from a cancelled run being applied to a new one. */
  readonly requestId: string;
  readonly entries: readonly {
    readonly name: string;
    readonly bytes: Uint8Array;
    /** `true` for already-compressed data: store it, do not deflate it. */
    readonly store: boolean;
  }[];
};

export type ZipResponse =
  | {
      readonly kind: "done";
      readonly requestId: string;
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: "failed";
      readonly requestId: string;
      readonly message: string;
    };

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (event: MessageEvent<ZipRequest>) => {
  const request = event.data;
  if (request.kind !== "zip") return;

  const zippable: Zippable = {};
  for (const entry of request.entries) {
    zippable[entry.name] = [
      entry.bytes,
      // `level: 0` is fflate's STORE. 6 is its default balance; higher levels
      // cost noticeably more CPU for single-digit percentages on prose.
      { level: entry.store ? 0 : 6 },
    ];
  }

  zip(zippable, (error, data) => {
    if (error !== null) {
      const failure: ZipResponse = {
        kind: "failed",
        requestId: request.requestId,
        message: error.message,
      };
      scope.postMessage(failure);
      return;
    }

    const done: ZipResponse = {
      kind: "done",
      requestId: request.requestId,
      bytes: data,
    };
    // Transferred back rather than copied: the archive is the largest thing this
    // worker produces and the main thread is about to hand it straight to a
    // Blob, so a structured clone of it would double peak memory at the worst
    // possible moment.
    scope.postMessage(done, [data.buffer as ArrayBuffer]);
  });
};
