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

const environmentSchema = z
  .object({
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

    /**
     * The S3 bucket assets live in, once there is one.
     *
     * **Optional, and its absence is the switch.** Set it and the product reads and
     * writes S3; leave it unset and it uses `ASSET_ROOT` on disk. One variable
     * rather than a separate `STORAGE_BACKEND=s3` flag, because two settings that
     * can disagree — a backend of `s3` with no bucket, or a bucket nobody reads —
     * is a configuration with an invalid state in it.
     *
     * `ASSET_ROOT` stays required either way. The filesystem store is what every
     * local run and the whole database suite use, and making it conditional would
     * mean a deployment typo silently falls back to writing recordings onto a
     * container's disk, where they vanish at the next deploy.
     */
    ASSET_BUCKET: z.string().min(1).optional(),

    /**
     * Where that bucket is. Required only when the bucket is set, which Zod cannot
     * express inside an object — the refinement below does it.
     */
    AWS_REGION: z.string().min(1).optional(),
  })
  .refine(
    (env) => env.ASSET_BUCKET === undefined || env.AWS_REGION !== undefined,
    {
      path: ["AWS_REGION"],
      message:
        "AWS_REGION is required when ASSET_BUCKET is set — the SDK would otherwise resolve a region from the ambient environment, and a bucket read from the wrong region fails as a redirect nobody reads.",
    },
  );

const parsed = environmentSchema.safeParse(process.env);

if (!parsed.success) {
  throw new Error(
    `Storage environment is not usable:\n${parsed.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n")}`,
  );
}

export const storageEnv = parsed.data;
