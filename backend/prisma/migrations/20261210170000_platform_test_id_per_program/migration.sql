-- Platform keys may reuse a test ID across different programs (admin picks which).
-- Still one platform key per (test_id, program_code).
DROP INDEX IF EXISTS "answer_keys_platform_test_id_uidx";

CREATE UNIQUE INDEX "answer_keys_platform_test_id_program_uidx"
  ON "answer_keys"("test_id", "program_code")
  WHERE "school_id" IS NULL AND "test_id" IS NOT NULL;
