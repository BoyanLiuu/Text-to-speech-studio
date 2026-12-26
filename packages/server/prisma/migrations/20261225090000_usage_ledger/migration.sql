-- The append-only accounting record.
--
-- §7's `UsageLedger`. It is a record, not the authority: `readBudget` still
-- derives the figures admission spends against from the jobs themselves, because
-- a derivation cannot drift from what it summarises. The ledger adds history the
-- jobs cannot express — a job carries one running reservation total, so a retry
-- appeared as a single lump entry dated at acceptance and the retry that
-- actually committed the money got no entry at all.
--
-- Qualified by hand, as every migration here is.
CREATE TABLE "text_to_speech_studio"."usage_ledger" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "owner_id" UUID NOT NULL,
  "job_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "microdollars" INTEGER NOT NULL,
  "stage_type" TEXT,
  "attempt" INTEGER,
  "operation_key" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "usage_ledger_pkey" PRIMARY KEY ("id"),

  -- Written off `LEDGER_EVENT_KINDS` and `STAGE_TYPES`, not from memory.
  -- CORRECTION has no writer yet and is listed anyway: a CHECK narrower than its
  -- own enum is how `audio_versions.capability` rejected the first valid row
  -- that used a third value.
  CONSTRAINT "usage_ledger_kind_check"
    CHECK ("kind" IN ('RESERVE', 'SETTLE', 'RELEASE', 'CORRECTION')),
  CONSTRAINT "usage_ledger_stage_type_check"
    CHECK ("stage_type" IS NULL OR "stage_type" IN ('AUDIO', 'MARKS')),

  -- An event that moves no money is not an event. Zero would sum into the
  -- account as a row somebody has to read and discount.
  CONSTRAINT "usage_ledger_microdollars_positive_check"
    CHECK ("microdollars" > 0),

  -- A stage event carries both halves of its identity or neither. One without
  -- the other cannot be keyed, and the operation key is what makes a repeated
  -- write a no-op instead of double accounting.
  CONSTRAINT "usage_ledger_stage_identity_check"
    CHECK (("stage_type" IS NULL) = ("attempt" IS NULL)),

  CONSTRAINT "usage_ledger_owner_id_fkey" FOREIGN KEY ("owner_id")
    REFERENCES "text_to_speech_studio"."users"("id") ON DELETE CASCADE,
  CONSTRAINT "usage_ledger_job_id_fkey" FOREIGN KEY ("job_id")
    REFERENCES "text_to_speech_studio"."generation_jobs"("id") ON DELETE CASCADE
);

-- §4: "maintain unique ledger operation keys for reserve, settle, release,
-- correction". This index IS that requirement — it is what lets a retried
-- completion or a replayed message record its event once.
CREATE UNIQUE INDEX "usage_ledger_operation_key_key"
  ON "text_to_speech_studio"."usage_ledger"("operation_key");

-- The usage page's read: one owner's recent events, newest first.
CREATE INDEX "usage_ledger_owner_id_created_at_id_idx"
  ON "text_to_speech_studio"."usage_ledger"("owner_id", "created_at" DESC, "id" DESC);

-- RLS with no policies, as on every table here.
ALTER TABLE "text_to_speech_studio"."usage_ledger" ENABLE ROW LEVEL SECURITY;
