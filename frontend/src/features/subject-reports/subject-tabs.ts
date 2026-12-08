import type { SubjectReportOption } from "@/types/subject-report";

/** Default tabs when the API has not yet returned `subjects` (admin / school). */
export const DEFAULT_SUBJECT_REPORT_TABS: SubjectReportOption[] = [
  { code: "ALL", label: "All subjects" },
  { code: "MATHEMATICS", label: "Maths" },
  { code: "PHYSICS", label: "Physics" },
  { code: "CHEMISTRY", label: "Chemistry" },
  { code: "BIOLOGY", label: "Biology" },
];

/** Header subtitle for the open class report — follows the active subject tab. */
export function subjectReportDescription(
  classLevel: number,
  subjectCode?: string | null,
  subjects?: SubjectReportOption[] | null,
) {
  const code = (subjectCode ?? "ALL").toUpperCase();
  const fromReport = subjects?.find((row) => row.code === code)?.label;
  const fromDefault = DEFAULT_SUBJECT_REPORT_TABS.find((row) => row.code === code)?.label;
  const label = fromReport ?? fromDefault ?? "All subjects";
  if (code === "ALL") {
    return `Class ${classLevel} · All subjects · marks and averages`;
  }
  return `Class ${classLevel} · ${label} · marks and averages`;
}
