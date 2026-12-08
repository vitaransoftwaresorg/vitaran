import type { SubjectReport, SubjectReportScore } from "@/types/subject-report";
import { cn } from "@/lib/utils";

function fmtNum(value: number, digits = 1) {
  return value.toFixed(value % 1 === 0 ? 0 : digits);
}

/** Marks on top, percentage underneath — out-of lives in the column heading. */
function ScoreCell({
  score,
  light,
}: {
  score: SubjectReportScore | null | undefined;
  light?: boolean;
}) {
  if (!score || (score.marks == null && score.percentage == null)) {
    return <span className={light ? "text-white/50" : "text-neutral-300"}>—</span>;
  }
  const marks = score.marks != null ? fmtNum(score.marks) : null;
  const pct = score.percentage != null ? `${fmtNum(score.percentage)}%` : null;
  return (
    <span className="inline-flex flex-col items-center gap-0.5 leading-tight">
      {marks ? (
        <span className={cn("font-semibold", light ? "text-white" : "text-neutral-800")}>
          {marks}
        </span>
      ) : null}
      {pct ? (
        <span className={cn("text-[11px]", light ? "text-white/75" : "text-neutral-500")}>
          {pct}
        </span>
      ) : null}
    </span>
  );
}

/** Students × tests marks + % (subject tabs live in the page header). */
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
        No test results for this subject yet.
      </p>
    );
  }

  const showSection = report.rows.some((row) => row.sectionName);
  const colNo = "w-10 min-w-10";
  const colReg = "w-[7.5rem] min-w-[7.5rem]";
  const colName = "w-44 min-w-44";
  const colSection = "w-20 min-w-20";
  const colTest = "w-[5.25rem] min-w-[5.25rem]";
  const colAvg = "w-[5.75rem] min-w-[5.75rem]";
  const stickyNameLeft = "left-40";
  const stickySectionLeft = "left-[21rem]";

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
              {report.tests.map((test) => {
                const max = report.testMaxes?.[test];
                return (
                  <th
                    key={test}
                    className={cn(
                      "px-2 py-2.5 text-center text-[11px] font-semibold tracking-wider whitespace-nowrap uppercase",
                      colTest,
                    )}
                  >
                    <span className="inline-flex flex-col items-center gap-0.5 leading-tight">
                      <span>Test {test}</span>
                      {max != null ? (
                        <span className="text-[10px] font-medium normal-case tracking-normal text-white/70">
                          out of {fmtNum(max, 0)}
                        </span>
                      ) : null}
                    </span>
                  </th>
                );
              })}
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
                    {row.rollNo || "—"}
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
                  {report.tests.map((test) => (
                    <td
                      key={test}
                      className={cn("px-2 py-2 text-center tabular-nums whitespace-nowrap", colTest)}
                    >
                      <ScoreCell score={row.scores[test]} />
                    </td>
                  ))}
                  <td
                    className={cn(
                      "sticky right-0 z-20 px-3 py-2 text-center tabular-nums shadow-[-2px_0_6px_-2px_rgb(0_0_0/0.08)]",
                      stripe ? "bg-brand-50" : "bg-brand-50/70",
                      colAvg,
                    )}
                  >
                    <ScoreCell score={row.average} />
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
              <td className={cn("sticky z-20 bg-brand-900 px-4 py-3.5", stickyNameLeft, colName)} />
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
                    "px-2 py-3 text-center font-semibold tabular-nums whitespace-nowrap",
                    colTest,
                  )}
                >
                  <ScoreCell score={report.testAverages[test]} light />
                </td>
              ))}
              <td
                className={cn(
                  "sticky right-0 z-20 bg-brand-800 px-3 py-3 text-center text-base font-bold tabular-nums shadow-[-2px_0_6px_-2px_rgb(0_0_0/0.25)]",
                  colAvg,
                )}
              >
                <ScoreCell score={report.overallAverage} light />
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
