-- What the identity menu shows.
--
-- Nullable, because both fields belong to the identity provider and there is
-- none until M09. Clerk supplies them then; the phase-1 seed fills them for the
-- three mock identities; a row without them falls back to the identity string
-- in `GET /api/v1/session` rather than being given an invented name.
--
-- Qualified, like every statement here: Prisma emits bare `"users"`.
ALTER TABLE "text_to_speech_studio"."users"
  ADD COLUMN "display_name" TEXT,
  ADD COLUMN "email" TEXT;
