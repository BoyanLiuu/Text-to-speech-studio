-- What a job's request asked for, so a replayed key can be checked against it.
--
-- §8 requires "same owner/key with different request fingerprint → 409", and
-- there was nothing to compare: a repeated `idempotency-key` returned the first
-- job regardless of what the second request asked for, so POSTing document B
-- under document A's key answered 202 with A's job and started nothing for B.
--
-- `NOT NULL` with no default, which fails on a non-empty table. Correct here —
-- `generation_jobs` holds no rows outside development, and the value can only be
-- produced by the code that builds the request. A default of `''` would make
-- every existing job match every future replay.
--
-- Qualified by hand, as every migration here is.
ALTER TABLE "text_to_speech_studio"."generation_jobs"
  ADD COLUMN "request_fingerprint" TEXT NOT NULL;
