import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminResultActions } from "@/features/results/admin-result-actions";
import { RESULTS_PATH } from "@/features/results/constants";
import { mergeClassSheets, resultSetsForClass } from "@/features/results/merge-class-sheets";
import { safeResultsReturnHref } from "@/features/results/portal-drive-path";
import { PortalResultSetView } from "@/features/results/portal-result-set-view";
import { selectedClass } from "@/features/results/result-set-view";
import { listClassScans } from "@/services/scans";
import { getResultSet, getResultSheet, listResultSets } from "@/services/results";
import type { ResultSheet } from "@/types/result";

export const metadata: Metadata = { title: "Results" };

export default async function ResultPage({ params, searchParams }: PageProps<"/admin/results/[id]">) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const resultSet = await getResultSet(id);
  const classLevel = resultSet && selectedClass(resultSet, query.class);
  if (!resultSet || !classLevel) {
    redirect(safeResultsReturnHref(query.from, RESULTS_PATH));
  }

  const siblings = await listResultSets({
    schoolId: resultSet.school.id,
    testNumber: resultSet.testNumber,
    limit: 100,
  }).then((sets) => resultSetsForClass(sets, resultSet, classLevel));

  const [sheetParts, scans] = await Promise.all([
    Promise.all(
      siblings.map((set) =>
        getResultSheet(set.id, classLevel).then((sheet) => sheet as ResultSheet | null),
      ),
    ),
    // All programs/sections for this class — omit program so scans aren't filtered to one set.
    listClassScans("admin", {
      schoolId: resultSet.school.id,
      testNumber: resultSet.testNumber,
      classLevel,
    }),
  ]);

  const sheet = mergeClassSheets(sheetParts.filter((part): part is ResultSheet => part != null));
  if (!sheet) {
    redirect(safeResultsReturnHref(query.from, RESULTS_PATH));
  }

  // Layout LiveRefresh keeps this page in sync across admin / school / teacher.
  return (
    <PortalResultSetView
      key={`${resultSet.id}:${sheet.classLevel}:all-sections`}
      resultSet={resultSet}
      sheet={sheet}
      scans={scans}
      basePath={RESULTS_PATH}
      portal="admin"
      showSchool
      actions={
        <AdminResultActions
          resultSetId={resultSet.id}
          schoolId={resultSet.school.id}
          schoolType={resultSet.school.type}
          program={resultSet.program}
          testNumber={resultSet.testNumber}
          classLevel={sheet.classLevel}
        />
      }
    />
  );
}
