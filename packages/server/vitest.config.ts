import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

/**
 * The suite that needs no database, with the storage environment supplied.
 *
 * `storage/env.ts` validates at **import**, which is deliberate — a missing
 * `ASSET_ROOT` should fail as a named variable rather than later as `ENOENT` on
 * a path like `undefined/owners/…`. The cost is that any test importing
 * anything downstream of it throws before `beforeAll` can set anything, and two
 * files worked around that with a dynamic import inside `beforeAll`.
 *
 * That workaround does not scale: `handler.test.ts` imports the worker in order
 * to spy on it, and a module object cannot be spied on if it is imported
 * dynamically inside a hook. Supplying the variables here fixes it once for
 * every test in the package.
 *
 * **Values chosen to be obviously inert.** The root is a directory under the
 * system temporary path that nothing creates — every test that writes bytes
 * makes its own `mkdtemp` and overrides this. The secret is the minimum length
 * the schema accepts and is used only by tests that compare one signature with
 * another, never to protect anything.
 *
 * `ASSET_BUCKET` and `GENERATION_QUEUE_URL` are deliberately absent, which is
 * what selects the filesystem store and the silent queue. A machine with either
 * exported would otherwise have this suite quietly testing AWS paths against no
 * AWS.
 */
export default defineConfig({
  test: {
    env: {
      ASSET_ROOT: join(tmpdir(), "readalong-vitest-assets"),
      ASSET_URL_SECRET: "a".repeat(32),
    },
    // `packages/server`'s own tests only. The `*.check.ts` files need a database
    // and have their own config — see `vitest.database.config.ts`.
    include: ["src/**/*.test.ts"],
  },
});
