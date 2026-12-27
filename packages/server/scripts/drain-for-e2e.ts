#!/usr/bin/env node
import { config } from "dotenv";

config({ path: new URL("../../../.env", import.meta.url) });

// Types are static; only the modules that read the environment are deferred, so
// that `config()` above has run before they validate it.
const { runOneStage } = await import("../src/generation/worker.ts");
const { sayProvider } = await import("../src/generation/say-provider.ts");
const { filesystemAssetStore } = await import("../src/storage/store.ts");

/**
 * Serve the real-mode end-to-end suite. **Test tooling only.**
 *
 * Two jobs, because both need this package and the suite cannot have it.
 * Playwright loads spec files as CommonJS and this package is ESM that uses
 * `import.meta`, so a spec that imported the worker would not even parse.
 *
 * Which is closer to the truth anyway — in production the worker IS a separate
 * process, and a spec that called it in-process would be testing a topology the
 * product does not have.
 *
 * `drain` (the default) finishes the queue with the REAL provider. Substituting
 * the speech was the first attempt and bought nothing worth its cost: a fake MP4
 * header is not decodable, so the reader answered "The audio could not be
 * played" and the suite could not assert that the bundle was usable — which is
 * most of what it exists to check. `say` is about a second per word per stage,
 * so the journey's eight words cost around fifteen seconds and every byte the
 * browser is served is a byte the product made.
 *
 * `sweep <title-prefix>` removes the documents a run leaves behind. The suite
 * deletes its own document through the UI, so this matters only after a failure
 * — but a failed run that poisons the next one costs more to diagnose than it
 * saves. The prefix is an argument rather than a constant here so the suite
 * stays the only place that decides what its documents are called.
 *
 * It refuses to run unless `E2E_DRAIN=enabled`. `drain` is now honest enough to
 * be harmless, but `sweep` deletes documents by name, and neither should ever be
 * reachable by accident.
 */
if (process.env.E2E_DRAIN !== "enabled") {
  console.error(
    "drain-for-e2e refuses to run without E2E_DRAIN=enabled. It drains the " +
      "queue and deletes documents by title, for the real-mode e2e suite only.",
  );
  process.exit(1);
}

if (process.argv[2] === "sweep") {
  const prefix = process.argv[3];
  if (prefix === undefined || prefix.length < 4) {
    // Four characters, so an empty or one-letter argument cannot be read as
    // "every document". A sweep is a deletion, and the argument is the only
    // thing bounding it.
    console.error("sweep needs a title prefix of at least four characters");
    process.exit(1);
  }

  const { prisma } = await import("../src/database/client.ts");
  const { removeDocument } = await import("../src/assets/removal.ts");

  const leftovers = await prisma.document.findMany({
    where: { title: { startsWith: prefix } },
    select: { id: true, ownerId: true },
  });

  for (const document of leftovers) {
    // Through `removeDocument`, not a bare delete: it takes the bytes before
    // the rows, and a sweep that dropped the rows alone would leave files no
    // row points at and no quota accounting reaches.
    await removeDocument({
      ownerId: document.ownerId,
      documentId: document.id,
    });
  }

  console.log(`[sweep] removed ${leftovers.length} document(s)`);
  process.exit(0);
}

// Bounded, so a stage that refuses to settle fails the suite with a message
// rather than hanging until Playwright's timeout says nothing useful.
const dependencies = { provider: sayProvider, store: filesystemAssetStore };
for (let turn = 0; turn < 10; turn += 1) {
  const report = await runOneStage(dependencies);
  if (report.kind === "idle") {
    console.log(`[drain] queue empty after ${turn} stage(s)`);
    process.exit(0);
  }
  console.log(`[drain] ${report.kind} ${report.stage.type}`);
  if (report.kind !== "recorded") {
    console.error(`[drain] unexpected outcome: ${report.kind}`);
    process.exit(1);
  }
}
console.error("[drain] ran out of turns without draining the queue");
process.exit(1);
