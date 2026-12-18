-- Per-section subject restrictions (independent of other sections in the same class/program).
ALTER TABLE "school_sections" ADD COLUMN "subjects" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Backfill from school program class offerings when present; otherwise the program catalog.
UPDATE "school_sections" AS ss
SET "subjects" = COALESCE(
  NULLIF(
    (
      SELECT spc."subjects"
      FROM "school_programs" AS sp
      INNER JOIN "school_program_classes" AS spc ON spc."school_program_id" = sp."id"
      WHERE sp."school_id" = ss."school_id"
        AND sp."program_id" = ss."program_id"
        AND spc."class_level" = ss."class_level"
      LIMIT 1
    ),
    ARRAY[]::TEXT[]
  ),
  (
    SELECT lp."subjects"
    FROM "learning_programs" AS lp
    WHERE lp."id" = ss."program_id"
  ),
  ARRAY[]::TEXT[]
);
