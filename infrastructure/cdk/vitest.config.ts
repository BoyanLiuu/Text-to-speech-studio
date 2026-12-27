import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // `offline.test.ts` spawns the CDK CLI, which takes seconds rather than
    // milliseconds. The default 5 s timeout fails it on a cold start.
    testTimeout: 180_000,
    hookTimeout: 180_000,
    // One at a time: both files synthesize into the same `cdk.out`, and two
    // runs racing there produce a missing-template failure that looks like a
    // broken stack.
    fileParallelism: false,
  },
});
