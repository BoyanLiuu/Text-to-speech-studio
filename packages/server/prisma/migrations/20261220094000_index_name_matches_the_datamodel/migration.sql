-- Renames the title index to the name the datamodel implies.
--
-- It was created by hand as `documents_owner_id_title_sort_key_idx`, and Prisma
-- derives `documents_owner_id_title_sort_key_id_idx` from
-- `@@index([ownerId, titleSortKey, id])` — the trailing column is part of the
-- generated name. A name mismatch is drift like any other: `migrate dev` kept
-- generating this exact rename, and a difference that regenerates every time is
-- one that eventually gets applied by accident.
--
-- This migration is Prisma's own output, kept rather than hand-written.
ALTER INDEX "text_to_speech_studio"."documents_owner_id_title_sort_key_idx"
  RENAME TO "documents_owner_id_title_sort_key_id_idx";
