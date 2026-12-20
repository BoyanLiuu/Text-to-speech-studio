-- The immutability trigger's message was being thrown away.
--
-- The first migration raised with `ERRCODE = 'restrict_violation'` (SQLSTATE
-- 23001), which reads correctly in SQL terms. Prisma maps 23001 to P2003 and
-- reports it as **"Foreign key constraint violated on the (not available)"** —
-- so an attempt to edit a snapshot surfaced as a foreign-key problem that does
-- not exist, with the explanation discarded. A developer following that message
-- would look at the relations and find nothing wrong.
--
-- Raising without an explicit code gives SQLSTATE P0001, which Prisma has no
-- mapping for and therefore passes through with its text intact. The exception
-- is for a human reading a stack trace; the code that matters is the refusal
-- itself, and that is unchanged.
CREATE OR REPLACE FUNCTION "text_to_speech_studio".refuse_snapshot_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'content_snapshots is append-only: % is bound to recordings by byte offset', OLD.id;
END;
$$;
