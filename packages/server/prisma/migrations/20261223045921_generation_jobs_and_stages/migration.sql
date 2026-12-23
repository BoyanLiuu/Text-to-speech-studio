-- Generation jobs and their two stages.
--
-- Qualified by hand, as every migration in this directory is: Prisma emits bare
-- identifiers that resolve against `search_path`, which on the migration
-- connection is the target schema and on an ordinary one is
-- `"$user", public, extensions`.

-- CreateTable
CREATE TABLE "text_to_speech_studio"."generation_jobs" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "snapshot_id" UUID NOT NULL,
    "voice_id" TEXT NOT NULL,
    "language_code" TEXT NOT NULL,
    "reserved_microdollars" INTEGER NOT NULL,
    "per_stage_microdollars" INTEGER NOT NULL,
    "estimated_duration_ms" INTEGER NOT NULL,
    "audio_version_id" UUID,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "generation_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "text_to_speech_studio"."generation_stages" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "diagnostic_code" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),

    CONSTRAINT "generation_stages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "generation_jobs_owner_id_created_at_id_idx" ON "text_to_speech_studio"."generation_jobs"("owner_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "generation_jobs_document_id_created_at_idx" ON "text_to_speech_studio"."generation_jobs"("document_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "generation_jobs_owner_id_idempotency_key_key" ON "text_to_speech_studio"."generation_jobs"("owner_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "generation_stages_job_id_type_key" ON "text_to_speech_studio"."generation_stages"("job_id", "type");

-- AddForeignKey
ALTER TABLE "text_to_speech_studio"."generation_jobs" ADD CONSTRAINT "generation_jobs_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "text_to_speech_studio"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "text_to_speech_studio"."generation_jobs" ADD CONSTRAINT "generation_jobs_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "text_to_speech_studio"."documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "text_to_speech_studio"."generation_jobs" ADD CONSTRAINT "generation_jobs_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "text_to_speech_studio"."content_snapshots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "text_to_speech_studio"."generation_stages" ADD CONSTRAINT "generation_stages_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "text_to_speech_studio"."generation_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- What the schema file cannot say.
-- ---------------------------------------------------------------------------
--
-- Both lists are read off `packages/shared` rather than typed from memory. The
-- `audio_versions.capability` CHECK was written from memory, allowed two of four
-- values, and would have rejected the first MARKS_ONLY recording as invalid
-- data.
ALTER TABLE "text_to_speech_studio"."generation_stages"
  ADD CONSTRAINT "generation_stages_type_known"
  CHECK ("type" IN ('AUDIO', 'MARKS'));

ALTER TABLE "text_to_speech_studio"."generation_stages"
  ADD CONSTRAINT "generation_stages_state_known"
  CHECK ("state" IN (
    'PENDING', 'SUBMITTING', 'WAITING_PROVIDER', 'VALIDATING',
    'SUCCEEDED', 'FAILED', 'NEEDS_RECONCILIATION', 'CANCELLED'
  ));

-- An attempt counts from one. Zero would mean "not yet attempted", which is what
-- the PENDING state already says.
ALTER TABLE "text_to_speech_studio"."generation_stages"
  ADD CONSTRAINT "generation_stages_attempt_positive"
  CHECK ("attempt" > 0);

-- Money is never negative, and a reservation of nothing is not a reservation.
-- Integer microdollars throughout (§7): floating point has no business holding
-- an amount that has to add up.
ALTER TABLE "text_to_speech_studio"."generation_jobs"
  ADD CONSTRAINT "generation_jobs_money_nonnegative"
  CHECK ("reserved_microdollars" >= 0 AND "per_stage_microdollars" >= 0);

-- Row Level Security, no policies, exactly as the four tables before it: the
-- owning role Prisma connects as bypasses RLS, and a leaked anon key reads
-- nothing.
ALTER TABLE "text_to_speech_studio"."generation_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "text_to_speech_studio"."generation_stages" ENABLE ROW LEVEL SECURITY;
