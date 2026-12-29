-- School Keys overrides are separate from customized Answer Keys, and unique per program.
ALTER TABLE "answer_keys"
  ADD COLUMN IF NOT EXISTS "school_override" BOOLEAN NOT NULL DEFAULT false;

-- Existing regular school keys are overrides. Customized Answer Keys stay primary keys.
UPDATE "answer_keys"
SET "school_override" = true
WHERE "school_id" IS NOT NULL
  AND "type" = 'REGULAR';

DROP INDEX IF EXISTS "answer_keys_school_section_test_id_uidx";

-- Customized (and any non-override) school-owned keys: one test ID per school/section.
CREATE UNIQUE INDEX "answer_keys_school_section_test_id_uidx"
  ON "answer_keys"(
    "test_id",
    "school_id",
    COALESCE("section_id", '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE "school_id" IS NOT NULL
    AND "school_override" = false
    AND "test_id" IS NOT NULL;

-- School Keys may reuse the base test ID, but only once per school + program + section.
CREATE UNIQUE INDEX "answer_keys_school_override_test_id_uidx"
  ON "answer_keys"(
    "test_id",
    "school_id",
    "program_code",
    COALESCE("section_id", '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE "school_override" = true
    AND "test_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "answer_keys_school_override_idx"
  ON "answer_keys"("school_id", "program_code", "school_override");
