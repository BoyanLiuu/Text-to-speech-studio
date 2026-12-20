-- M05 slice 1: documents and their snapshots.
--
-- EVERY identifier below is schema-qualified, and that is not style. Prisma
-- generated this file with bare names — `CREATE TABLE "users"` — which resolve
-- against the connection's `search_path`. On this database that path is
-- `"$user", public, extensions`, so the generated version would have created
-- these tables in `public`: the schema shared with `paste`, `cadence`,
-- `pinsplash`, `livepoll`, `tiny_url` and `hacker_news_clone`. It happened to
-- be empty, so nothing would have collided and nothing would have complained.
-- Qualifying them makes the target a property of the migration rather than of
-- whoever runs it.

CREATE SCHEMA IF NOT EXISTS "text_to_speech_studio";

-- CreateTable
CREATE TABLE "text_to_speech_studio"."users" (
    "id" UUID NOT NULL,
    "clerk_user_id" TEXT,
    "mock_identity" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "text_to_speech_studio"."documents" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "current_text" TEXT NOT NULL,
    "current_text_hash" CHAR(64) NOT NULL,
    "code_point_count" INTEGER NOT NULL,
    "favorite" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "text_to_speech_studio"."content_snapshots" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "hash" CHAR(64) NOT NULL,
    "normalization_version" INTEGER NOT NULL,
    "code_point_count" INTEGER NOT NULL,
    "byte_count" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_clerk_user_id_key" ON "text_to_speech_studio"."users"("clerk_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_mock_identity_key" ON "text_to_speech_studio"."users"("mock_identity");

-- CreateIndex
CREATE INDEX "documents_owner_id_updated_at_id_idx" ON "text_to_speech_studio"."documents"("owner_id", "updated_at" DESC, "id");

-- CreateIndex
CREATE UNIQUE INDEX "content_snapshots_document_id_hash_normalization_version_key" ON "text_to_speech_studio"."content_snapshots"("document_id", "hash", "normalization_version");

-- AddForeignKey
ALTER TABLE "text_to_speech_studio"."documents" ADD CONSTRAINT "documents_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "text_to_speech_studio"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "text_to_speech_studio"."content_snapshots" ADD CONSTRAINT "content_snapshots_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "text_to_speech_studio"."documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- A snapshot is immutable, and the database is what says so.
-- ---------------------------------------------------------------------------
--
-- D011 and FEATURE_ARCHITECTURE §2: a recording's word timings are byte offsets
-- into one exact text. Edit that text and every highlight in the recording
-- points at the wrong word — the one failure a read-along reader cannot
-- tolerate, and one that looks like a bug in the engine rather than in the data.
--
-- The application is careful about this. Being careful is not a guarantee: a
-- repair script, a future feature, or a mistaken `UPDATE` in a console all
-- bypass the application entirely. A trigger does not, which is why this is
-- here and not in TypeScript.
--
-- Deletes are allowed. A snapshot may be removed with its document; what is
-- forbidden is changing what a snapshot SAYS while recordings still point into
-- it.
CREATE OR REPLACE FUNCTION "text_to_speech_studio".refuse_snapshot_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'content_snapshots is append-only: % is bound to recordings by byte offset', OLD.id
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "content_snapshots_immutable"
BEFORE UPDATE ON "text_to_speech_studio"."content_snapshots"
FOR EACH ROW
EXECUTE FUNCTION "text_to_speech_studio".refuse_snapshot_update();
