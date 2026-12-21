-- Drops the trigram index that `20261220083359` no longer creates.
--
-- That migration was edited to stop creating it — see the comment there for why
-- an index whose operator class lives in `extensions` cannot survive a shadow
-- replay. Editing it leaves this database still holding the index, so it is
-- dropped explicitly here rather than by hand.
--
-- `IF EXISTS`, so a fresh replay where the index was never created is a no-op
-- rather than an error.
DROP INDEX IF EXISTS "text_to_speech_studio"."documents_search_key_trgm_idx";
