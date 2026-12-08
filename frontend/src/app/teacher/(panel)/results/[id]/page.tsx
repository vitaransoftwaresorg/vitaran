import { redirect } from "next/navigation";
import { TEACHER_RESULTS_PATH } from "@/features/results/constants";
import { mergeClassSheets, resultSetsForClass } from "@/features/results/merge-class-sheets";
import { safeResultsReturnHref } from "@/features/results/portal-drive-path";
import { PortalResultSetView } from "@/features/results/portal-result-set-view";
import { selectedClass } from "@/features/results/result-set-view";
import { listClassScans } from "@/services/scans";
import {
  getTeacherResultSet,
  getTeacherResultSheet,
  listTeacherResultSets,
} from "@/services/results";
import type { ResultSheet } from "@/types/result";

export default async function TeacherResultDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ class?: string; from?: string }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const resultSet = await getTeacherResultSet(id);
  const classLevel = resultSet && selectedClass(resultSet, query.class);
  if (!resultSet || !classLevel) {
    redirect(safeResultsReturnHref(query.from, TEACHER_RESULTS_PATH));
  }

  const siblings = await listTeacherResultSets().then((sets) =>
    resultSetsForClass(sets, resultSet, classLevel),
  );

  const [sheetParts, scans] = await Promise.all([
    Promise.all(
      siblings.map((set) =>
        getTeacherResultSheet(set.id, classLevel).then((sheet) => sheet as ResultSheet | null),
      ),
    ),
    listClassScans("teacher", {
      schoolId: resultSet.school.id,
      testNumber: resultSet.testNumber,
      classLevel,
    }),
  ]);

  const sheet = mergeClassSheets(sheetParts.filter((part): part is ResultSheet => part != null));
  // Deleted from admin / missing sheet — return to the test folder, not a hard 404.
  if (!sheet) {
    redirect(safeResultsReturnHref(query.from, TEACHER_RESULTS_PATH));
  }

  if (!resultSet.published || !sheet.published) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 px-6 py-10 text-center">
        <p className="text-sm font-semibold text-amber-950">Not Published</p>
        <p className="mt-1 text-sm text-amber-800">
          This result is not published yet. It will open here once the admin publishes it.
        </p>
      </div>
    );
  }

  return (
    <PortalResultSetView
      key={`${resultSet.id}:${sheet.classLevel}:all-sections`}
      resultSet={resultSet}
      sheet={sheet}
      scans={scans}
      basePath={TEACHER_RESULTS_PATH}
      showDownload={false}
      portal="teacher"
    />
  );
}
