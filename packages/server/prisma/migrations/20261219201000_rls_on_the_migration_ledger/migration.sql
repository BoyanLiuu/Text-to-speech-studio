-- `_prisma_migrations` is a table in this schema too — guarded, because it is
-- also not always there.
--
-- The previous migration covered the three tables the application owns and left
-- Prisma's own bookkeeping uncovered, because that is the list the review named.
-- The workspace rule says every table, and this is one: with RLS off, a leaked
-- anon key could read this app's migration history and — worse — write to it,
-- which is how you convince `prisma migrate` that applied migrations are missing
-- and get offered a database reset.
--
-- The guard is not defensive habit. The first version was unconditional and
-- broke `prisma migrate dev`, which builds a SHADOW database, replays every
-- migration into it and diffs the result. Prisma does not put the ledger in
-- `text_to_speech_studio` there, so the replay died with
-- `relation "text_to_speech_studio._prisma_migrations" does not exist` — leaving
-- the project unable to GENERATE a migration while still able to apply one. A
-- migration that touches the migration tool's own bookkeeping has to tolerate
-- that table being somewhere else, or not existing at all.
--
-- Safe for the same reason as the others: `prisma migrate` connects as the role
-- that owns the table, and an owner bypasses RLS while no policy exists for
-- anyone else.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_tables
    WHERE schemaname = 'text_to_speech_studio'
      AND tablename = '_prisma_migrations'
  ) THEN
    EXECUTE 'ALTER TABLE "text_to_speech_studio"."_prisma_migrations" ENABLE ROW LEVEL SECURITY';
  END IF;
END
$$;
