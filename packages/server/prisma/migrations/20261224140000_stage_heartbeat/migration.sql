-- Last sign of life from the worker holding a stage.
--
-- `started_at` cannot answer "is this still running". A local synthesis is one
-- `say` invocation per word, so a document at the 100 000 code-point ceiling
-- legitimately occupies a stage for hours — and a fixed timeout over
-- `started_at` would either strand a crashed worker's stage for hours or steal a
-- live worker's stage mid-synthesis. Neither is recoverable: the stranded stage
-- holds a reservation against the shared cap and blocks DUPLICATE_IN_FLIGHT for
-- that document and voice, and retry refuses anything but a confirmed failure.
--
-- Nullable with no default: a stage that has never been claimed has never
-- reported, and `NULL` says that where an epoch default would claim it went
-- silent in 1970.
--
-- Qualified by hand, as every migration here is.
ALTER TABLE "text_to_speech_studio"."generation_stages"
  ADD COLUMN "heartbeat_at" TIMESTAMPTZ(3);

-- The sweep's query: SUBMITTING stages whose heartbeat is old. Without it that
-- is a scan of every stage the product has ever run, on a schedule.
CREATE INDEX "generation_stages_state_heartbeat_at_idx"
  ON "text_to_speech_studio"."generation_stages"("state", "heartbeat_at");
