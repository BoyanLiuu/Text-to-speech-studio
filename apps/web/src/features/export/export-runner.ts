import { EXPORT_LIMITS } from "@readalong/shared/limits";
import type { ZipRequest, ZipResponse } from "./zip.worker";

/**
 * Fetching assets, driving the worker, and handing the result to the browser.
 *
 * The parts of §6 that are easy to skip and expensive to skip:
 *
 *  - **Size is checked before and during the fetch.** `Content-Length` is a
 *    claim, not a guarantee, so the running total is checked as chunks arrive
 *    too. A server that under-reports would otherwise fill memory on a phone.
 *  - **Cancellation is immediate.** An `AbortController` stops the fetches and
 *    `terminate()` stops the worker — not a flag the worker checks between
 *    entries, because deflating one large entry is where the time goes and a
 *    cooperative cancel would wait for it.
 *  - **A request id guards every reply.** A worker message that arrives after
 *    the reader cancelled and started again must not be applied to the new run.
 *  - **Nothing claims a percentage it cannot measure.** Bytes fetched are known;
 *    compression progress is not, and §6 forbids inventing it.
 */

export type ExportStage =
  | "idle"
  | "fetching"
  | "archiving"
  | "handing-over"
  | "done"
  | "cancelled"
  | "failed";

export type ExportProgress = {
  readonly stage: ExportStage;
  /** Bytes fetched so far — measured, never estimated. */
  readonly fetchedBytes: number;
  /** Total the server claimed, or 0 when it declined to say. */
  readonly claimedBytes: number;
  readonly message: string | null;
};

export type ZipEntry = {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly store: boolean;
};

/**
 * Fetch one asset, refusing to buffer more than the ceiling.
 *
 * Reads the body as a stream rather than calling `arrayBuffer()`, which is the
 * only way to stop early: `arrayBuffer()` resolves after the whole body is in
 * memory, by which point refusing it is theatre.
 */
export const fetchAsset = async (
  url: string,
  signal: AbortSignal,
  onProgress: (fetched: number, claimed: number) => void,
  /**
   * Bytes already held by this export.
   *
   * The ceiling is on the *archive's* sources, not on one asset: capping each
   * asset separately let a 90 MB audio and a 90 MB marks file both pass, after
   * which the runner held ~180 MB of entries plus the finished zip — exactly the
   * exhaustion `EXPORT_LIMITS` documents itself as preventing.
   */
  alreadyHeld = 0,
): Promise<Uint8Array> => {
  const remaining = EXPORT_LIMITS.maxSourceBytes - alreadyHeld;
  if (remaining <= 0) {
    throw new Error(
      `An export will hold ${formatBytes(EXPORT_LIMITS.maxSourceBytes)} in total, and that is already used.`,
    );
  }
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Could not fetch the asset (${response.status}).`);
  }

  // `Number("")` is 0 but `Number("abc")` is NaN, and `NaN > limit` is false —
  // so a malformed header would slip past the check below and then render as
  // "of NaN" in the progress label.
  const header = Number(response.headers.get("content-length"));
  const claimed = Number.isFinite(header) && header > 0 ? header : 0;
  if (claimed > remaining) {
    throw new Error(
      `That asset is ${formatBytes(claimed)}, and only ${formatBytes(remaining)} of this export's ${formatBytes(EXPORT_LIMITS.maxSourceBytes)} budget is left.`,
    );
  }

  const body = response.body;
  if (body === null) {
    // No stream — a mocked response, or a browser without streaming bodies.
    // The claimed size has already been checked; this is the fallback path.
    const buffer = new Uint8Array(await response.arrayBuffer());
    onProgress(buffer.byteLength, claimed);
    return buffer;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let fetched = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    fetched += value.byteLength;
    // The header was a claim. This is the measurement, and it is what stops a
    // server that under-reports from filling memory.
    if (fetched > remaining) {
      await reader.cancel();
      throw new Error(
        `That asset is larger than the ${formatBytes(remaining)} left in this export's budget.`,
      );
    }
    chunks.push(value);
    onProgress(fetched, claimed);
  }

  const joined = new Uint8Array(fetched);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
};

export const formatBytes = (bytes: number): string => {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${bytes} bytes`;
};

/**
 * Hand a blob to the browser as a download.
 *
 * The object URL is revoked on the next task rather than immediately: revoking
 * synchronously after `click()` races the browser's own read of it in Safari,
 * and the result is a download that silently produces nothing. §6 says to revoke
 * "safely after browser handoff" — and also, pointedly, that handoff "is not
 * proof of saved file", which is why nothing here reports success.
 */
export const handOver = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
};

export type ZipRunner = {
  readonly run: (entries: readonly ZipEntry[]) => Promise<Uint8Array>;
  readonly cancel: () => void;
};

/**
 * One worker, created on demand and terminated when it is finished with.
 *
 * Terminating rather than keeping it warm: an export is a rare, deliberate act,
 * and a worker that outlives it holds its last archive's memory until the page
 * navigates.
 */
export const createZipRunner = (): ZipRunner => {
  let worker: Worker | null = null;
  let currentId: string | null = null;
  /**
   * How to settle the run in flight.
   *
   * `cancel` used to terminate the worker and stop there, leaving the promise
   * `run` returned pending forever — so a cancel during "building the archive"
   * stranded that call and its closure. The UI appeared to recover only because
   * it set its own state.
   */
  let settle: ((error: Error) => void) | null = null;

  const dispose = (reason?: Error) => {
    worker?.terminate();
    worker = null;
    currentId = null;
    if (reason !== undefined) settle?.(reason);
    settle = null;
  };

  return {
    run: (entries) =>
      new Promise<Uint8Array>((resolve, reject) => {
        dispose();
        const requestId = crypto.randomUUID();
        currentId = requestId;

        const created = new Worker(
          new URL("./zip.worker.ts", import.meta.url),
          { type: "module" },
        );
        worker = created;

        settle = reject;

        created.onmessage = (event: MessageEvent<ZipResponse>) => {
          // A reply from a run the reader cancelled must not be applied to the
          // one they started instead.
          if (event.data.requestId !== currentId) return;
          if (event.data.kind === "done") resolve(event.data.bytes);
          else reject(new Error(event.data.message));
          dispose();
        };
        created.onerror = (event) => {
          if (currentId !== requestId) return;
          reject(new Error(event.message || "The archive could not be built."));
          dispose();
        };

        const request: ZipRequest = { kind: "zip", requestId, entries };
        /**
         * Transferred, so nothing is copied on the way in — which detaches them
         * in this thread, so every buffer here must be owned outright.
         *
         * It is. `fetchAsset` allocates a fresh array per asset, and the text
         * entries come from a fresh `TextEncoder` call. §6's rule about never
         * detaching the reader's live buffers is satisfied by there being none:
         * the `<audio>` element plays from its `src`, so no JavaScript buffer
         * backs playback at all. An earlier version copied every entry before
         * transferring "to protect" those buffers, which doubled peak memory at
         * the ceiling this module polices and protected nothing.
         */
        created.postMessage(
          request,
          entries.map((entry) => entry.bytes.buffer as ArrayBuffer),
        );
      }),
    cancel: () => dispose(new Error("The export was cancelled.")),
  };
};
