import type { SubjectReport } from "@/types/subject-report";
import { cn } from "@/lib/utils";

function fmt(value: number | null | undefined) {
  if (value == null) return "—";
  const text = value.toFixed(value % 1 === 0 ? 0 : 1);
  return `${text}%`;
}

/** Students × tests percentages, with student averages and a class-average footer. */
export function SubjectReportTable({ report }: { report: SubjectReport }) {
  if (report.rows.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-neutral-200 bg-white px-4 py-10 text-center text-sm text-neutral-500">
        No students in this class yet.
      </p>
    );
  }

  if (report.tests.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-neutral-200 bg-white px-4 py-10 text-center text-sm text-neutral-500">
        No test results for this class yet.
      </p>
    );
  }

  const showSection = report.rows.some((row) => row.sectionName);
  // Fixed widths so many tests always force a side scroll instead of squashing columns.
  const colNo = "w-10 min-w-10";
  const colReg = "w-[7.5rem] min-w-[7.5rem]";
  const colName = "w-44 min-w-44";
  const colSection = "w-20 min-w-20";
  const colTest = "w-[4.75rem] min-w-[4.75rem]";
  const colAvg = "w-[5.5rem] min-w-[5.5rem]";
  const stickyNameLeft = "left-40"; // # (2.5rem) + Reg No (7.5rem)
  const stickySectionLeft = "left-[21rem]"; // + Student (11rem)

  return (
    <div className="overflow-hidden rounded-2xl border border-brand-100 bg-white shadow-[0_12px_32px_-20px_rgb(25_28_95/0.35)]">
      <div className="overflow-x-auto overscroll-x-contain">
        <table className="w-max min-w-full border-collapse text-sm">
          <thead>
            <tr className="bg-brand-900 text-white">
              <th
                className={cn(
                  "sticky left-0 z-30 bg-brand-900 px-2 py-3 text-left text-[11px] font-semibold tracking-wider uppercase",
                  colNo,
                )}
              >
                #
              </th>
              <th
                className={cn(
                  "sticky left-10 z-30 bg-brand-900 px-3 py-3 text-left text-[11px] font-semibold tracking-wider uppercase",
                  colReg,
                )}
              >
                Reg No
              </th>
              <th
                className={cn(
                  "sticky z-30 bg-brand-900 px-4 py-3 text-left text-[11px] font-semibold tracking-wider uppercase",
                  stickyNameLeft,
                  colName,
                  !showSection && "shadow-[2px_0_6px_-2px_rgb(0_0_0/0.25)]",
                )}
              >
                Student
              </th>
              {showSection ? (
                <th
                  className={cn(
                    "sticky z-30 bg-brand-900 px-3 py-3 text-center text-[11px] font-semibold tracking-wider uppercase shadow-[2px_0_6px_-2px_rgb(0_0_0/0.25)]",
                    stickySectionLeft,
                    colSection,
                  )}
                >
                  Section
                </th>
              ) : null}
              {report.tests.map((test) => (
                <th
                  key={test}
                  className={cn(
                    "px-2 py-3 text-center text-[11px] font-semibold tracking-wider whitespace-nowrap uppercase",
                    colTest,
                  )}
                >
                  Test {test}
                </th>
              ))}
              <th
                className={cn(
                  "sticky right-0 z-30 bg-brand-800 px-3 py-3 text-center text-[11px] font-semibold tracking-wider uppercase shadow-[-2px_0_6px_-2px_rgb(0_0_0/0.25)]",
                  colAvg,
                )}
              >
                Average
              </th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map((row, index) => {
              const stripe = index % 2 === 1;
              const rowBg = stripe ? "bg-brand-50" : "bg-white";
              return (
                <tr
                  key={row.studentId}
                  className={cn("border-b border-neutral-100 last:border-0", rowBg)}
                >
                  <td
                    className={cn(
                      "sticky left-0 z-20 px-2 py-2.5 text-left text-neutral-400 tabular-nums",
                      rowBg,
                      colNo,
                    )}
                  >
                    {index + 1}
                  </td>
                  <td
                    className={cn(
                      "sticky left-10 z-20 px-3 py-2.5 text-left font-semibold text-neutral-900 tabular-nums",
                      rowBg,
                      colReg,
                    )}
                  >
                    {row.rollNo}
                  </td>
                  <td
                    className={cn(
                      "sticky z-20 truncate px-4 py-2.5 text-left font-medium text-neutral-800",
                      stickyNameLeft,
                      rowBg,
                      colName,
                      !showSection && "shadow-[2px_0_6px_-2px_rgb(0_0_0/0.08)]",
                    )}
                    title={row.name}
                  >
                    {row.name}
                  </td>
                  {showSection ? (
                    <td
                      className={cn(
                        "sticky z-20 px-3 py-2.5 text-center font-semibold text-brand-800 shadow-[2px_0_6px_-2px_rgb(0_0_0/0.08)]",
                        stickySectionLeft,
                        rowBg,
                        colSection,
                      )}
                    >
                      {row.sectionName ?? "—"}
                    </td>
                  ) : null}
                  {report.tests.map((test) => {
                    const value = row.scores[test];
                    return (
                      <td
                        key={test}
                        className={cn(
                          "px-2 py-2.5 text-center tabular-nums whitespace-nowrap",
                          colTest,
                          value == null ? "text-neutral-300" : "text-neutral-700",
                        )}
                      >
                        {fmt(value)}
                      </td>
                    );
                  })}
                  <td
                    className={cn(
                      "sticky right-0 z-20 px-3 py-2.5 text-center font-bold tabular-nums text-brand-950 shadow-[-2px_0_6px_-2px_rgb(0_0_0/0.08)]",
                      stripe ? "bg-brand-50" : "bg-brand-50/70",
                      colAvg,
                    )}
                  >
                    {fmt(row.average)}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-brand-800 bg-brand-900 text-white">
              <td
                className={cn(
                  "sticky left-0 z-20 bg-brand-900 px-2 py-3.5 text-left text-sm font-bold tracking-wide whitespace-nowrap",
                  colNo,
                )}
              >
                Avg
              </td>
              <td
                className={cn(
                  "sticky left-10 z-20 bg-brand-900 px-3 py-3.5 text-left text-sm font-bold tracking-wide whitespace-nowrap",
                  colReg,
                )}
              >
                Class average
              </td>
              <td
                className={cn(
                  "sticky z-20 bg-brand-900 px-4 py-3.5",
                  stickyNameLeft,
                  colName,
                )}
              />
              {showSection ? (
                <td
                  className={cn(
                    "sticky z-20 bg-brand-900 shadow-[2px_0_6px_-2px_rgb(0_0_0/0.25)]",
                    stickySectionLeft,
                    colSection,
                  )}
                />
              ) : null}
              {report.tests.map((test) => (
                <td
                  key={test}
                  className={cn(
                    "px-2 py-3.5 text-center font-semibold tabular-nums whitespace-nowrap",
                    colTest,
                  )}
                >
                  {fmt(report.testAverages[test])}
                </td>
              ))}
              <td
                className={cn(
                  "sticky right-0 z-20 bg-brand-800 px-3 py-3.5 text-center text-base font-bold tabular-nums shadow-[-2px_0_6px_-2px_rgb(0_0_0/0.25)]",
                  colAvg,
                )}
              >
                {fmt(report.overallAverage)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
