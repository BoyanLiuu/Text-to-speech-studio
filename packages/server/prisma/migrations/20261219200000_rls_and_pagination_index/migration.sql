-- Two corrections from the second review pass.

-- ---------------------------------------------------------------------------
-- 1. Row Level Security, enabled with no policies.
-- ---------------------------------------------------------------------------
--
-- The workspace rule is to enable RLS on every table and attach no policies, as
-- defence in depth. The two halves of why that works:
--
--   * Prisma connects as the role that OWNS these tables, and a table owner
--     bypasses RLS, so every application query is unaffected. Nothing needs a
--     policy for the app to keep working.
--   * A leaked `anon` key then reads nothing at all, because with RLS on and no
--     policy there is no row any other role is permitted to see.
--
-- The first migration argued this was unnecessary: a non-`public` schema is not
-- exposed by PostgREST unless somebody adds it in the Supabase dashboard. That
-- is true and it is not a guarantee — it is one checkbox, in a project shared
-- with five other apps, between an anon key and unrestricted read and write on
-- `users`, `documents` and `content_snapshots`. Structure that depends on
-- nobody ticking a box is a convention wearing a structure's clothes.
--
-- NOT `FORCE ROW LEVEL SECURITY`: that would apply the (absent) policies to the
-- owner too, and lock the application out of its own tables.
ALTER TABLE "text_to_speech_studio"."users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "text_to_speech_studio"."documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "text_to_speech_studio"."content_snapshots" ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 2. The pagination index did not serve the pagination.
-- ---------------------------------------------------------------------------
--
-- It was created as `("owner_id", "updated_at" DESC, "id")` — `id` ascending —
-- while the library read is `ORDER BY updated_at DESC, id DESC`. Postgres can
-- scan an index forwards or backwards, which covers `(updated_at DESC, id ASC)`
-- and `(updated_at ASC, id DESC)`; the query asks for neither, so the planner
-- had to sort the owner's entire document set on every page.
--
-- Nothing failed. The rows came back in the right order, by sorting, and the
-- index sat there looking like it was doing the job its comment claimed.
DROP INDEX "text_to_speech_studio"."documents_owner_id_updated_at_id_idx";

CREATE INDEX "documents_owner_id_updated_at_id_idx"
  ON "text_to_speech_studio"."documents" ("owner_id", "updated_at" DESC, "id" DESC);
