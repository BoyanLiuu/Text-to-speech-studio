import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Refuse to run the database checks while a generation worker is up.
 *
 * The worker claims pending stages **globally** — it has no notion of which jobs
 * are test fixtures — so a running one takes stages these suites just created,
 * synthesizes them, and finds the rows deleted underneath it. Both sides then
 * fail, and neither failure says why: the worker logs `stale` for jobs that no
 * longer exist, and the suite reports a sweep reclaiming two stages when it
 * expected one.
 *
 * This cost three debugging detours in one session before becoming a guard. A
 * note in a document would have cost a fourth.
 *
 * `pgrep` rather than anything clever: the local provider is macOS-only, so this
 * workflow is too, and a missing `pgrep` is treated as "no worker" rather than
 * as a reason to block the suite.
 */
export const setup = async () => {
  try {
    const { stdout } = await run("pgrep", ["-f", "scripts/worker.ts"]);
    const pids = stdout.trim().split("\n").filter(Boolean);
    if (pids.length > 0) {
      throw new Error(
        `A generation worker is running (pid ${pids.join(", ")}).\n` +
          `It claims pending stages globally, so it will take the stages these\n` +
          `checks create and they will fail for reasons that have nothing to do\n` +
          `with the code. Stop it first:\n\n` +
          `  pkill -f scripts/worker.ts\n`,
      );
    }
  } catch (error) {
    // `pgrep` exits 1 when nothing matched, which is the normal case.
    if (error instanceof Error && error.message.startsWith("A generation")) {
      throw error;
    }
  }
};
