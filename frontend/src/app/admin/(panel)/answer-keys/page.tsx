import type { Metadata } from "next";
import { setAnswerKeyPublishedAction } from "@/features/answer-keys/actions";
import { AnswerKeysDrive, type DrivePath } from "@/features/answer-keys/answer-keys-drive";
import { parseListFilters } from "@/features/documents/list-filters";
import { listRecentAnswerKeys } from "@/services/answer-keys";
import { listAdminPrograms } from "@/services/programs";
import { listAdminSchoolSections } from "@/services/sections";
import { listSchoolOptions } from "@/services/schools";

export const metadata: Metadata = { title: "Answer Keys" };

export default async function AdminAnswerKeysPage({ searchParams }: PageProps<"/admin/answer-keys">) {
  const [schools, programs] = await Promise.all([listSchoolOptions(), listAdminPrograms()]);
  const filters = parseListFilters(await searchParams, {
    programCodes: programs.map((program) => program.code),
  });
  const answerKeys = await listRecentAnswerKeys({
    testNumber: filters.testNumber,
    type: filters.type,
    schoolId: filters.schoolId,
    program: filters.schoolId ? undefined : filters.program,
  });

  // Customized schools can run several catalog programs across their classes —
  // fetch the live roster so the program list matches School Keys, not a guess.
  const organization = filters.schoolId
    ? await listAdminSchoolSections(filters.schoolId).catch(() => null)
    : null;

  const path: DrivePath = {
    program: filters.program,
    schoolId: filters.schoolId,
    testNumber: filters.testNumber,
  };

  return (
    <AnswerKeysDrive
      items={answerKeys}
      programs={programs}
      schools={schools}
      path={path}
      organization={organization}
      publishAction={setAnswerKeyPublishedAction}
    />
  );
}
