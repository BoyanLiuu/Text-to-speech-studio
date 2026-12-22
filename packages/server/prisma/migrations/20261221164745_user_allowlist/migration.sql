-- Whether an account may use the product, which is not whether it exists.
--
-- Qualified, as every statement in this directory is: Prisma emits bare
-- `"users"`, which resolves against `search_path` — and on the migration
-- connection that is the target schema, while on an ordinary connection it is
-- `"$user", public, extensions`. Three migrations in this project have already
-- been bitten by the difference.
--
-- `DEFAULT false` is the whole point. A row created by any future path — a
-- Clerk webhook at M09, a repair script, a test fixture — is denied until
-- something deliberately allows it. The opposite default would make every
-- accident an admission.
ALTER TABLE "text_to_speech_studio"."users"
  ADD COLUMN "allowlisted" BOOLEAN NOT NULL DEFAULT false;
