import { makeHandler } from "./handler-core.ts";
import { runOneStage } from "./worker.ts";

/**
 * The Lambda entry point: `handler-core` wired to the real worker.
 *
 * Everything interesting — the per-record claim, which outcomes redeliver, what
 * reaches a log — is in `handler-core.ts` and tested there. This file exists to
 * supply `runOneStage`, and is the only thing in the pair that imports the
 * database.
 */
export const handler = makeHandler(runOneStage);
