-- Recordings, and the two keys the library search and sort are defined by.
--
-- Qualified by hand again. Prisma emitted bare `"documents"` and
-- `"audio_versions"`, which resolve against `search_path` — `"$user", public,
-- extensions` on this connection. The first migration had the same problem and
-- the lesson taken from it was to READ the generated SQL, not to assume the
-- generator had learned.

-- ---------------------------------------------------------------------------
-- The library keys.
-- ---------------------------------------------------------------------------
--
-- NOT NULL with no default, and no backfill. Prisma warns this fails on a
-- non-empty table, and that is the behaviour worth having: the value can only be
-- produced by `searchKey`/`titleSortKey` in `packages/shared`, so there is no
-- default this migration could supply. Filling `''` would leave existing
-- documents findable under nothing and sorted before everything — wrong answers
-- rather than an error. A populated environment needs a backfill written
-- against those functions, and should be made to notice.
ALTER TABLE "text_to_speech_studio"."documents"
  ADD COLUMN "search_key"     TEXT NOT NULL,
  ADD COLUMN "title_sort_key" TEXT NOT NULL;

-- No index on `search_key`, deliberately.
--
-- The `q` filter is a substring match on the folded title, which only a trigram
-- GIN index can serve — and `pg_trgm` lives in the `extensions` schema, which
-- the SHADOW database `prisma migrate dev` builds does not have. Qualifying the
-- operator class as `extensions.gin_trgm_ops` fixed `migrate deploy` and broke
-- migration GENERATION with `schema "extensions" does not exist`; leaving it
-- bare broke deploy instead. Both failures are the same shape as the ledger-RLS
-- one: a migration reaching outside the schema it owns.
--
-- The index was removed rather than worked around, because at this size it is
-- not needed. A personal library is tens to hundreds of documents, and a
-- sequential scan over an owner's rows — already narrowed by the owner-scoped
-- indexes below — is microseconds. Bring it back when a real library is large
-- enough to measure, and then make the migration self-sufficient by creating
-- the extension it needs.

-- Title ordering, owner-scoped, with the id tie-break that keeps paging stable.
CREATE INDEX "documents_owner_id_title_sort_key_idx"
  ON "text_to_speech_studio"."documents" ("owner_id", "title_sort_key", "id");

-- ---------------------------------------------------------------------------
-- Recordings.
-- ---------------------------------------------------------------------------
CREATE TABLE "text_to_speech_studio"."audio_versions" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "snapshot_id" UUID NOT NULL,
    "capability" TEXT NOT NULL,
    "voice_id" TEXT NOT NULL,
    "language_code" TEXT NOT NULL,
    "duration_ms" INTEGER,
    "size_bytes" INTEGER NOT NULL,
    "deleting" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audio_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "audio_versions_document_id_created_at_id_idx"
  ON "text_to_speech_studio"."audio_versions" ("document_id", "created_at" DESC, "id" DESC);

-- AddForeignKey
ALTER TABLE "text_to_speech_studio"."audio_versions"
  ADD CONSTRAINT "audio_versions_document_id_fkey"
  FOREIGN KEY ("document_id") REFERENCES "text_to_speech_studio"."documents"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "text_to_speech_studio"."audio_versions"
  ADD CONSTRAINT "audio_versions_snapshot_id_fkey"
  FOREIGN KEY ("snapshot_id") REFERENCES "text_to_speech_studio"."content_snapshots"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Two constraints the schema file cannot express.
-- ---------------------------------------------------------------------------
--
-- `capability` is one of two words, and the contract in `packages/shared` already
-- says so — but the contract validates what leaves the server, not what enters
-- the table. A repair script or a future writer that stores "full" in lower case
-- produces a row every reader parses and rejects, and the parse failure points
-- at the reader.
ALTER TABLE "text_to_speech_studio"."audio_versions"
  ADD CONSTRAINT "audio_versions_capability_known"
  CHECK ("capability" IN ('FULL', 'AUDIO_ONLY'));

-- A duration of zero is not a short recording, it is a missing measurement, and
-- the column already distinguishes them with NULL. Allowing both means two
-- values for one state, and the subtitle exports refuse a zero-length recording
-- while reporting it as "the length is not known".
ALTER TABLE "text_to_speech_studio"."audio_versions"
  ADD CONSTRAINT "audio_versions_duration_positive"
  CHECK ("duration_ms" IS NULL OR "duration_ms" > 0);

-- Row Level Security, enabled with no policies, exactly as the three tables
-- before it: the owning role Prisma connects as bypasses RLS, and a leaked anon
-- key reads nothing.
ALTER TABLE "text_to_speech_studio"."audio_versions" ENABLE ROW LEVEL SECURITY;
