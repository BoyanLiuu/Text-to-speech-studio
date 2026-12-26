-- The two switches that stop the product spending money.
--
-- §7's "Runtime controls", as a row rather than environment variables. The
-- difference is the point: an environment variable needs a deploy to change, and
-- the moment you need a kill switch is the moment you cannot wait for one.
--
-- Qualified by hand, as every migration here is.
CREATE TABLE "text_to_speech_studio"."runtime_controls" (
  "id" TEXT NOT NULL DEFAULT 'singleton',
  "generation_enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "delivery_enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "runtime_controls_pkey" PRIMARY KEY ("id"),

  -- §7 asks for a "unique active config constraint". A fixed key is the cheapest
  -- form of it: a second configuration cannot exist to disagree with the first,
  -- and no code has to decide which of two rows is in force.
  CONSTRAINT "runtime_controls_singleton_check" CHECK ("id" = 'singleton')
);

-- The row exists and both switches are on.
--
-- Seeded here because reads FAIL CLOSED: with no row there is no generation and
-- no new signed URL. That is the wanted behaviour for a corrupted or
-- half-migrated database and the wrong behaviour for a fresh one, so the
-- migration that creates the table is also what makes the product work.
--
-- Turning the product off is therefore `UPDATE ... SET generation_enabled =
-- FALSE`, and deleting the row is a bigger hammer that stops both.
INSERT INTO "text_to_speech_studio"."runtime_controls" ("id")
VALUES ('singleton');

-- RLS with no policies, as on every table here.
ALTER TABLE "text_to_speech_studio"."runtime_controls" ENABLE ROW LEVEL SECURITY;
