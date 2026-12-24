-- The files a recording is made of.
--
-- §7's `Asset`, minus the bucket: at M06 the bytes are on the filesystem under a
-- configured root and `storage_key` is the path relative to it. At M09 the same
-- key becomes an S3 key and the bucket joins it from configuration, so no row
-- has to move.
--
-- Qualified by hand, as every migration here is: Prisma emits bare identifiers
-- and the runtime connection's `search_path` does not include this schema.
CREATE TABLE "text_to_speech_studio"."assets" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "audio_version_id" UUID NOT NULL,
  "type" TEXT NOT NULL,
  "storage_key" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "checksum" TEXT,
  "state" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "assets_pkey" PRIMARY KEY ("id"),

  -- Both CHECKs are written off the enums in `packages/shared/src/domain`, not
  -- from memory. `audio_versions.capability` shipped a constraint listing two of
  -- its four values and rejected the first valid row that used a third.
  CONSTRAINT "assets_type_check" CHECK ("type" IN ('AUDIO', 'MARKS')),
  CONSTRAINT "assets_state_check" CHECK ("state" IN ('READY', 'DELETING')),

  -- A size is bytes on disk. Negative is not a quantity, and zero is a file that
  -- was created and never written — both would be summed into the quota.
  --
  -- Do NOT relax this to allow zero for an empty marks file. Text with no words
  -- at all (punctuation only, which `validateDraft` permits) produces an empty
  -- JSONL, and §5 already says what that means: "only an empty result degrades
  -- the version to audio-only". The recording gets AUDIO_ONLY capability and no
  -- MARKS row, which is the modelled outcome; a zero-byte asset row would be the
  -- product claiming a timings file that cannot highlight anything.
  CONSTRAINT "assets_size_positive_check" CHECK ("size_bytes" > 0),

  CONSTRAINT "assets_audio_version_id_fkey" FOREIGN KEY ("audio_version_id")
    REFERENCES "text_to_speech_studio"."audio_versions"("id") ON DELETE CASCADE
);

-- Two rows claiming one object is how deleting one recording removes another
-- recording's file.
CREATE UNIQUE INDEX "assets_storage_key_key"
  ON "text_to_speech_studio"."assets"("storage_key");

-- One asset of each type per recording. A second AUDIO row for one version is a
-- retry that wrote twice — the duplicate settlement §3 forbids.
CREATE UNIQUE INDEX "assets_audio_version_id_type_key"
  ON "text_to_speech_studio"."assets"("audio_version_id", "type");

-- RLS with no policies, as on every table here: the role Prisma connects as owns
-- the table and bypasses it, so application queries are unaffected while a
-- leaked anon key reads nothing.
ALTER TABLE "text_to_speech_studio"."assets" ENABLE ROW LEVEL SECURITY;
