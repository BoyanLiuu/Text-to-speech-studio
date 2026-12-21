-- The stored keys have to be compared as bytes, and were not.
--
-- `keys.ts` justifies storing these columns with the claim that "SQL then
-- compares bytes and cannot disagree with the browser". That is true only under
-- `COLLATE "C"`. The columns were plain TEXT, so `ORDER BY title_sort_key` used
-- the database's collation — `en_US.UTF-8` — which is not byte order.
--
-- Measured rather than argued: across 992 ordered pairs of realistic titles, the
-- column's ordering disagreed with byte ordering on two of them. `"a-b"` against
-- `"a_b"` sorts one way in the browser and the other way in the database,
-- because glibc gives a hyphen and an underscore different weights than their
-- code points do. Two in a thousand is exactly the "one title in a thousand"
-- failure the stored key exists to prevent, and it was reintroduced by the
-- column type.
--
-- The differential test missed it for the same reason it was written: `byKey`
-- compares with JavaScript `<`, which IS byte order, so it agreed with itself.
-- It now compares the way Postgres will.
--
-- `search_key` gets the same treatment. Collation does not change what `LIKE`
-- matches, so this one is for the claim rather than for a bug: both columns are
-- compared as bytes, and neither depends on which locale the database was
-- created with.
--
-- Rewriting a column's type rebuilds its indexes, including the GIN trigram
-- index. Cheap here — the table is empty — and worth knowing on a populated one.
ALTER TABLE "text_to_speech_studio"."documents"
  ALTER COLUMN "title_sort_key" TYPE TEXT COLLATE "C",
  ALTER COLUMN "search_key"     TYPE TEXT COLLATE "C";
