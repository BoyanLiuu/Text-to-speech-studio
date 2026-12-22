-- The capability CHECK rejected two of the four legal values.
--
-- `20261220083359` added `CHECK (capability IN ('FULL', 'AUDIO_ONLY'))` with a
-- comment asserting that "`capability` is one of two words". It is one of four:
-- `VERSION_CAPABILITIES` in `packages/shared` is FULL, AUDIO_ONLY, MARKS_ONLY
-- and UNAVAILABLE, and the enum was never read before the constraint was
-- written.
--
-- Not academic. The mock's own `settleFinishedJobs` produces `MARKS_ONLY`
-- whenever the audio stage fails and the timings succeed — "text and raw timing
-- export, no playback" — so the first such generation under the real API would
-- have been refused by the database, as a constraint violation, on data the
-- domain considers entirely valid. `UNAVAILABLE` is the same story for a
-- recording whose assets both failed validation.
--
-- Written against the enum rather than from memory this time. The point of a
-- CHECK is to say what the domain says; one that says less is a bug wearing a
-- safety jacket.
ALTER TABLE "text_to_speech_studio"."audio_versions"
  DROP CONSTRAINT "audio_versions_capability_known";

ALTER TABLE "text_to_speech_studio"."audio_versions"
  ADD CONSTRAINT "audio_versions_capability_known"
  CHECK ("capability" IN ('FULL', 'AUDIO_ONLY', 'MARKS_ONLY', 'UNAVAILABLE'));
