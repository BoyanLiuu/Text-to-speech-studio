import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Refuse to run this suite while a generation worker is up.
 *
 * The same guard `verify:db` has, for the same reason: the worker claims pending
 * stages **globally**, so a running one takes the stages this journey creates,
 * the drain finds an empty queue, and the reader opens a recording that was never
 * made. Nothing in that chain of failures mentions the worker.
 *
 * A `globalSetup`, so it belongs to the suite and cannot be bypassed by invoking
 * Playwright directly. It does not precede `webServer` — Playwright starts the
 * two alongside each other — so the production build begins and is then killed,
 * which still costs seconds rather than the three minutes it would take to run.
 *
 * It delegates to `packages/server`, which owns the check. Playwright loads this
 * file as CommonJS and that package is ESM, so a child process is the only way to
 * reach it — and one guard shelled out to beats two copies of `pgrep` that drift.
 */
const refuseIfWorkerIsRunning = async () => {
  try {
    await run("pnpm", ["--filter", "@readalong/server", "check:no-worker"], {
      cwd: "../..",
    });
  } catch (error) {
    // The script prints the explanation and the `pkill` line to stderr; `pnpm`
    // adds its own exit noise on top, so the message is what matters, not the
    // wrapper's.
    const stderr =
      error !== null && typeof error === "object" && "stderr" in error
        ? String(error.stderr)
        : String(error);
    throw new Error(stderr);
  }
};

export default refuseIfWorkerIsRunning;
