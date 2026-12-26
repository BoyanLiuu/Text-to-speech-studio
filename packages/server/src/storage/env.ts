import { isAbsolute } from "node:path";
import { z } from "zod";

/**
 * Where generated assets are written, read once and validated.
 *
 * Parsed rather than read, like `database/env.ts` and for the same reason: a
 * missing value asserted with `!` fails later as `ENOENT` on a path like
 * `undefined/owners/…`, which reads as a bug in key construction rather than as
 * a missing variable.
 *
 * This module reads `process.env` and does not fill it. Loading `.env` belongs
 * to whoever starts the process.
 */

const environmentSchema = z.object({
  /**
   * The root every asset key is resolved against.
   *
   * **Absolute, required.** A relative root resolves against the process's
   * working directory, and the two processes that will write here — the worker
   * and the Next server — are started from different directories, so a relative
   * root means the worker writes files the web app cannot find. The failure is
   * also silent in the worst way: both halves work in isolation and only the
   * reader comes up empty.
   *
   * No default. A default would put somebody's recordings in a directory they
   * did not choose, and at M09 this variable becomes a bucket name where a
   * guessed default is worse still.
   */
  /**
   * The key signed asset URLs are issued and verified with.
   *
   * Required, with no default: a default secret is a published secret, and this
   * one is what stands between a guessed asset id and somebody's recording. At
   * M09 it becomes AWS credentials and the signing moves to S3.
   *
   * Rotating it invalidates every URL already issued, which is at most fifteen
   * minutes of readers needing a refresh.
   */
  ASSET_URL_SECRET: z
    .string()
    .min(
      32,
      "ASSET_URL_SECRET must be at least 32 characters — it signs URLs that are bearer credentials until they expire.",
    ),

  ASSET_ROOT: z.string().min(1).refine(isAbsolute, {
    message:
      "ASSET_ROOT must be an absolute path — the worker and the web server run from different working directories, so a relative root makes the worker write files the reader cannot find.",
  }),
});

const parsed = environmentSchema.safeParse(process.env);

if (!parsed.success) {
  throw new Error(
    `Storage environment is not usable:\n${parsed.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n")}`,
  );
}

export const storageEnv = parsed.data;
