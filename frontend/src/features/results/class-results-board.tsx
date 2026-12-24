"use client";

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type FocusEvent,
} from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { useSetDrivePathCrumbs } from "@/components/layout/drive-path-context";
import { useRegisterInPageBack } from "@/components/layout/in-page-back";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { matchesSearch, TableSearch } from "@/components/shared/table-search";
import type { DriveCrumb } from "@/features/documents/drive-browser";
import { ProfileLink } from "@/components/shared/profile-link";
import { silenceLive } from "@/features/live/silence";
import { useResetOnScopeChange } from "@/hooks/use-reset-on-scope-change";
import { cn } from "@/lib/utils";
import type { LearningProgram } from "@/types/program";
import type { ResultCell, ResultSet, ResultSheet } from "@/types/result";
import type { SchoolClassTestRow } from "@/types/answer-key";
import { formatMarks, type ClassScan } from "@/types/scan";
import type { Student, StudentDetail } from "@/types/student";
import { StudentDetailView } from "@/features/students/student-detail-view";
import { saveManualResultAction } from "./actions";
import { AssignWalkInRollButton } from "./assign-walk-in-roll";
import { ClassSheetExports } from "./class-sheet-exports";
import { DeleteStudentResultButton } from "./delete-student-result";
import { isUnnamedStudent } from "@/features/scan/roll-helpers";
import { matchClassScansToRows } from "./match-class-scan";
import { ClassOmrDownload, OmrCell } from "./omr-files";
import { RankCardCell } from "./rank-card-files";
import type { DrivePath, DriveSchool } from "./drive-path";
import { resultProgramFields } from "./school-program";
import {
  columnRole,
  computeRows,
  ensureRankColumns,
  foldName,
  foldRoll,
  identityCell,
  maxFromLabel,
  numberCell,
  subjectMaxMarks,
  type ColumnRole,
  type RankPeerTotals,
} from "./result-columns";

function toStudentDetail(row: Student, school: DriveSchool): StudentDetail {
  return {
    ...row,
    school: { id: school.id, name: school.name, code: school.code },
  };
}

type BoardRow = { key: string; cells: ResultCell[] };

function cellText(value: ResultCell | undefined) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return formatMarks(value);
  return String(value);
}

const foldLabel = (label: string) =>
  label.replaceAll("\n", " ").replace(/\s+/g, " ").trim().toLowerCase();

/** Index in the saved sheet that feeds each table column (same label, same role, or same subject). */
function sourceColumns(columns: string[], saved: string[]) {
  const savedRoles = saved.map(columnRole);
  return columns.map((label) => {
    const exact = saved.findIndex(
      (other) => foldLabel(other) === foldLabel(label),
    );
    if (exact >= 0) return exact;
    const role = columnRole(label);
    if (role === "subject") {
      const prefix = foldLabel(label).slice(0, 4);
      return saved.findIndex(
        (other, index) =>
          savedRoles[index] === "subject" &&
          foldLabel(other).startsWith(prefix),
      );
    }
    return role ? savedRoles.indexOf(role) : -1;
  });
}

function rowHasMarkCells(row: ResultCell[], roles: ColumnRole[]) {
  return roles.some(
    (role, index) =>
      (role === "subject" || role === "total") && numberCell(row[index]) != null,
  );
}

function absorbMarkCells(target: ResultCell[], source: ResultCell[], roles: ColumnRole[]) {
  if (!rowHasMarkCells(source, roles) || rowHasMarkCells(target, roles)) return;
  for (let index = 0; index < roles.length; index += 1) {
    if (roles[index] === "subject" || roles[index] === "total") {
      target[index] = source[index] ?? null;
    }
  }
}

function buildRows(
  columns: string[],
  students: Student[],
  sheet: ResultSheet | null,
  classLevel: number,
): BoardRow[] {
  const roles = columns.map(columnRole);
  const saved = sheet?.columns ?? [];
  const sources = sourceColumns(columns, saved);
  const savedRoll = saved.map(columnRole).indexOf("roll");
  const savedName = saved.map(columnRole).indexOf("name");
  const savedRows = new Map<string, ResultCell[]>();
  const blankByName = new Map<string, ResultCell[]>();
  const blankUnnamed: ResultCell[][] = [];
  for (const row of sheet?.rows ?? []) {
    const roll = savedRoll >= 0 ? foldRoll(row[savedRoll]) : "";
    if (roll) {
      savedRows.set(roll, row);
      continue;
    }
    const name = savedName >= 0 ? foldName(row[savedName]) : "";
    if (!name) {
      blankUnnamed.push(row);
      continue;
    }
    const prior = blankByName.get(name);
    const savedRoles = saved.map(columnRole);
    if (!prior || (rowHasMarkCells(row, savedRoles) && !rowHasMarkCells(prior, savedRoles))) {
      blankByName.set(name, row);
    }
  }
  const fromSaved = (row: ResultCell[] | undefined) =>
    sources.map((source) =>
      row && source >= 0 ? (row[source] ?? null) : null,
    );

  // One roster seat per registration; blank-roll seats dedupe by name.
  const seenRolls = new Set<string>();
  const seenBlankNames = new Set<string>();
  const uniqueStudents = students.filter((student) => {
    const roll = foldRoll(student.rollNo);
    if (!roll) {
      const name = foldName(student.name);
      if (!name || seenBlankNames.has(name)) return false;
      seenBlankNames.add(name);
      return true;
    }
    if (seenRolls.has(roll)) return false;
    seenRolls.add(roll);
    return true;
  });

  // Student list is the school roster for this class — sheet/OMR marks fill matching rolls only.
  const rosterRolls = new Set(uniqueStudents.map((student) => foldRoll(student.rollNo)).filter(Boolean));
  const rosterNameIndexes = new Map<string, number[]>();
  uniqueStudents.forEach((student, index) => {
    const name = foldName(student.name);
    if (!name) return;
    const list = rosterNameIndexes.get(name) ?? [];
    list.push(index);
    rosterNameIndexes.set(name, list);
  });

  const roster = uniqueStudents.map((student) => {
    const cells = fromSaved(savedRows.get(foldRoll(student.rollNo)));
    roles.forEach((role, index) => {
      const value = identityCell(role, { ...student, classLevel });
      if (value !== undefined) cells[index] = value;
    });
    return { key: student.id, cells };
  });

  const savedClass = saved.map(columnRole).indexOf("class");
  const walkIns: BoardRow[] = [];
  const walkInByName = new Map<string, BoardRow>();
  const takeWalkInOrAbsorb = (savedRow: ResultCell[], key: string) => {
    if (savedClass >= 0) {
      const classText = String(savedRow[savedClass] ?? "").trim();
      if (classText && !classCellMatches(classText, classLevel)) return;
    }
    const name = savedName >= 0 ? foldName(savedRow[savedName]) : "";
    const matches = name ? rosterNameIndexes.get(name) : undefined;
    const incoming = fromSaved(savedRow);
    // Unique roster name: put marks on that seat for this test. Never keep a
    // second same-name walk-in next to a roster row that already has marks.
    if (matches?.length === 1) {
      const target = roster[matches[0]!]!;
      if (rowHasMarkCells(incoming, roles) && !rowHasMarkCells(target.cells, roles)) {
        absorbMarkCells(target.cells, incoming, roles);
        return;
      }
      if (rowHasMarkCells(target.cells, roles)) return;
      if (!rowHasMarkCells(incoming, roles)) return;
    }
    // True walk-in (name not on roster / ambiguous) — this test only, never a roster create.
    const cells = incoming;
    if (!name) {
      if (rowHasMarkCells(cells, roles)) walkIns.push({ key, cells });
      return;
    }
    const prior = walkInByName.get(name);
    if (!prior || (rowHasMarkCells(cells, roles) && !rowHasMarkCells(prior.cells, roles))) {
      walkInByName.set(name, { key, cells });
    }
  };

  for (const [roll, savedRow] of savedRows) {
    if (rosterRolls.has(roll)) continue;
    takeWalkInOrAbsorb(savedRow, `walk-in:${roll}`);
  }
  for (const [name, savedRow] of blankByName) {
    takeWalkInOrAbsorb(savedRow, `walk-in:blank:${name}`);
  }
  blankUnnamed.forEach((savedRow, index) => {
    takeWalkInOrAbsorb(savedRow, `walk-in:blank:unnamed:${index}`);
  });
  walkIns.push(...walkInByName.values());
  // Same rule as backend: markless walk-ins are OMR ghosts — hide on every school.
  const scoredWalkIns = walkIns.filter((row) => rowHasMarkCells(row.cells, roles));

  const rankedRoster = byRank(columns, roster, classLevel);
  if (scoredWalkIns.length === 0) return rankedRoster;
  return [...rankedRoster, ...byRank(columns, scoredWalkIns, classLevel)];
}

/** Highest total first (class rank order); students without marks go last. */
function byRank(columns: string[], rows: BoardRow[], classLevel: number) {
  const totalCol = columns.map(columnRole).indexOf("total");
  if (totalCol < 0) return rows;
  const computed = computeRows(
    columns,
    rows.map((row) => row.cells.map(toCell)),
    classLevel,
  );
  const totals = new Map(
    rows.map((row, index) => [
      row.key,
      numberCell(computed[index]?.[totalCol]),
    ]),
  );
  return [...rows].sort(
    (a, b) =>
      (totals.get(b.key) ?? -Infinity) - (totals.get(a.key) ?? -Infinity),
  );
}

/** Class-Sec cell is "10-A" / "10" — require the class number, not a prefix (so 1 ≠ 10). */
function classCellMatches(text: string, classLevel: number) {
  const match = text.trim().match(/^(\d{1,2})/);
  return match ? Number(match[1]) === classLevel : false;
}

/** Rank roster students by marks; keep walk-in rows at the end of the class list. */
function byRankKeepingWalkIns(columns: string[], rows: BoardRow[], classLevel: number) {
  const roster = rows.filter((row) => !row.key.startsWith("walk-in:"));
  const walkIns = rows.filter((row) => row.key.startsWith("walk-in:"));
  return [...byRank(columns, roster, classLevel), ...byRank(columns, walkIns, classLevel)];
}

/** Total is always the sum of subject marks; it's typed only on sheets without subject columns. */
function isEditable(role: ColumnRole, hasSubjects: boolean) {
  if (role === "total") return !hasSubjects;
  return role === "subject" || role === null;
}

function toCell(value: ResultCell) {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isNaN(number) ? text : number;
}

type ClassResultsBoardProps = {
  students: Student[];
  columns: string[];
  sheet: ResultSheet | null;
  resultSet: ResultSet | null;
  /** All enrolled-program result sets for this class (save/assign/delete route per program). */
  classResultSets?: ResultSet[];
  school: DriveSchool;
  programs: LearningProgram[];
  path: DrivePath & {
    schoolId: string;
    testNumber: number;
    classLevel: number;
  };
  backHref: string;
  breadcrumbs: DriveCrumb[];
  scans: ClassScan[];
  /** Real answer-key / OMR test ID resolved on the server (never a T-N placeholder). */
  resolvedTestId?: string;
  /** When sections have different Test IDs — show each; when shared, a single class-wide row. */
  sectionTestIds?: SchoolClassTestRow[];
  /** Other schools' totals for live Overall Rank (enter board merges local programs). */
  rankPeers?: RankPeerTotals;
};

export function ClassResultsBoard({
  students,
  columns: columnsProp,
  sheet,
  resultSet,
  classResultSets = [],
  school,
  programs,
  path,
  backHref,
  breadcrumbs,
  scans,
  resolvedTestId,
  sectionTestIds = [],
  rankPeers,
}: ClassResultsBoardProps) {
  const columns = useMemo(
    () => ensureRankColumns(columnsProp, [], path.classLevel, rankPeers).columns,
    [columnsProp, path.classLevel, rankPeers],
  );
  const setsAtClass = useMemo(() => {
    if (classResultSets.length > 0) return classResultSets;
    return resultSet ? [resultSet] : [];
  }, [classResultSets, resultSet]);
  const setByProgram = useMemo(() => {
    const map = new Map<string, ResultSet>();
    for (const set of setsAtClass) {
      if (set.program) map.set(set.program, set);
    }
    return map;
  }, [setsAtClass]);
  const cardTarget =
    resultSet && sheet ? { resultSetId: resultSet.id, classLevel: path.classLevel } : null;
  /** Rank cards come from saved results, so only students with saved marks get one. */
  const savedRolls = useMemo(() => {
    const savedRoles = (sheet?.columns ?? []).map(columnRole);
    const rollCol = savedRoles.indexOf("roll");
    if (rollCol < 0) return new Set<string>();
    const markCols = savedRoles.flatMap((role, index) =>
      role === "subject" || role === "total" ? [index] : [],
    );
    return new Set(
      (sheet?.rows ?? [])
        .filter((row) => markCols.some((index) => numberCell(row[index]) != null))
        .map((row) => foldRoll(row[rollCol])),
    );
  }, [sheet]);
  const router = useRouter();
  const [rows, setRows] = useState(() =>
    buildRows(columns, students, sheet, path.classLevel),
  );
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [pending, startTransition] = useTransition();
  const [openedStudent, setOpenedStudent] = useState<StudentDetail | null>(null);
  /** Block LiveRefresh from wiping cells the operator is still typing. */
  const dirtyRef = useRef(false);
  const byId = useMemo(() => {
    const map = new Map<string, StudentDetail>();
    for (const row of students) {
      map.set(row.id, toStudentDetail(row, school));
    }
    return map;
  }, [students, school]);

  // Soft-nav between classes must not keep a previous student search.
  useResetOnScopeChange(
    `${path.schoolId}:${path.classLevel}:${path.testNumber}:${path.program}`,
    () => {
      setQuery("");
      setOpenedStudent(null);
      dirtyRef.current = false;
    },
  );

  // Enter page stays open a long time — keep SSE refresh quiet so the board doesn't thrash.
  useEffect(() => {
    silenceLive(60_000);
    const id = window.setInterval(() => silenceLive(60_000), 45_000);
    return () => window.clearInterval(id);
  }, []);

  // When another device saves an OMR, LiveRefresh reloads props — pull marks into the table.
  // Skip while local edits are pending so typing isn't interrupted.
  useEffect(() => {
    if (dirtyRef.current) return;
    setRows(buildRows(columns, students, sheet, path.classLevel));
  }, [columns, students, sheet, path.classLevel]);

  const roles = useMemo(() => columns.map(columnRole), [columns]);
  const rollCol = roles.indexOf("roll");
  const nameCol = roles.indexOf("name");
  const hasSubjects = roles.includes("subject");
  const computed = useMemo(
    () =>
      computeRows(
        columns,
        rows.map((row) => row.cells.map(toCell)),
        path.classLevel,
        rankPeers,
      ),
    [columns, rows, path.classLevel, rankPeers],
  );
  const emptyTargets = useMemo(() => {
    const markCols = roles.flatMap((role, index) =>
      role === "subject" || role === "total" ? [index] : [],
    );
    const byKey = new Map(rows.map((row) => [row.key, row]));
    return students.filter((student) => {
      const row = byKey.get(student.id);
      if (!row) return true;
      return !markCols.some((index) => numberCell(row.cells[index]) != null);
    });
  }, [students, rows, roles]);
  const blankNameMatchIndex = useMemo(() => {
    const counts = new Map<string, number>();
    const indexes = new Map<string, number>();
    for (const row of rows) {
      if (!row.key.startsWith("walk-in:blank:")) continue;
      const name = (nameCol >= 0 ? cellText(row.cells[nameCol]) : "").trim().toLowerCase();
      const next = counts.get(name) ?? 0;
      indexes.set(row.key, next);
      counts.set(name, next + 1);
    }
    return indexes;
  }, [rows, nameCol]);
  /** One OMR per row — blank rolls match by name only (never share one blank scan). */
  const scanByRowKey = useMemo(
    () =>
      matchClassScansToRows(
        scans,
        rows.map((row) => ({
          key: row.key,
          roll: rollCol >= 0 ? cellText(row.cells[rollCol]) : "",
          name: nameCol >= 0 ? cellText(row.cells[nameCol]) : "",
          blankNameIndex: blankNameMatchIndex.get(row.key),
        })),
      ),
    [scans, rows, rollCol, nameCol, blankNameMatchIndex],
  );
  const visibleRows = useMemo(
    () =>
      rows
        .map((row, index) => ({ row, index }))
        .filter(({ row }) =>
          matchesSearch(
            deferredQuery,
            rollCol >= 0 ? cellText(row.cells[rollCol]) : null,
            nameCol >= 0 ? cellText(row.cells[nameCol]) : null,
          ),
        ),
    [rows, deferredQuery, rollCol, nameCol],
  );

  // Top navbar only — breadcrumbs prop is already folder levels (no "Results" root).
  const setDrivePath = useSetDrivePathCrumbs();
  useEffect(() => {
    if (!setDrivePath || openedStudent) return;
    setDrivePath(breadcrumbs);
    return () => setDrivePath([]);
  }, [breadcrumbs, setDrivePath, openedStudent]);

  const closeStudent = useCallback(() => setOpenedStudent(null), []);
  useRegisterInPageBack(openedStudent ? closeStudent : null);

  const openStudent = (studentId: string) => {
    const detail = byId.get(studentId);
    if (!detail) {
      toast.error("Student not found.");
      return;
    }
    setOpenedStudent(detail);
  };

  const refocus = useRef<HTMLElement | null>(null);

  /** Re-rank once focus leaves a row, so the row being typed in never jumps. */
  function onRowBlur(event: FocusEvent<HTMLTableRowElement>) {
    const next = event.relatedTarget as HTMLElement | null;
    if (next && event.currentTarget.contains(next)) return;
    refocus.current = next;
    setRows((current) => byRankKeepingWalkIns(columns, current, path.classLevel));
  }

  useLayoutEffect(() => {
    const target = refocus.current;
    refocus.current = null;
    if (target?.isConnected && document.activeElement !== target)
      target.focus();
  }, [rows]);

  function setCell(rowKey: string, column: number, value: string) {
    const role = roles[column];
    if (
      (role === "subject" || role === "total") &&
      !/^-?\d*\.?\d*$/.test(value.trim())
    ) {
      toast.error("Enter marks in numbers only", { id: "marks-numbers" });
      return;
    }
    const max =
      role === "subject"
        ? subjectMaxMarks(columns, column)
        : role === "total"
          ? maxFromLabel(columns[column]!)
          : null;
    const mark = numberCell(value);
    if (max != null && mark != null && mark > max) {
      toast.error(
        `${columns[column]!.replace(/\s*\(.*\)\s*$/, "")} can't be more than ${max}`,
        {
          id: "max-marks",
        },
      );
      return;
    }
    dirtyRef.current = true;
    // Keep SSE refreshes off while the operator is typing.
    silenceLive(8_000);
    setRows((current) =>
      current.map((row) =>
        row.key === rowKey
          ? {
              ...row,
              cells: row.cells.map((cell, index) =>
                index === column ? value : cell,
              ),
            }
          : row,
      ),
    );
  }

  const isPlaceholderTestId = (value: string | null | undefined) => {
    const id = value?.trim() ?? "";
    return !id || id === "-" || /^T-\d+$/i.test(id);
  };

  /** Prefer a real OMR/answer-key test ID over placeholders like "T-2". */
  const classTestId = (() => {
    if (resolvedTestId?.trim() && !isPlaceholderTestId(resolvedTestId)) {
      return resolvedTestId.trim();
    }
    const fromScans = scans
      .map((scan) => scan.testId?.trim())
      .find((id) => id && !isPlaceholderTestId(id));
    if (fromScans) return fromScans;
    const fromSet = resultSet?.testId?.trim();
    if (fromSet && !isPlaceholderTestId(fromSet)) return fromSet;
    return "";
  })();

  /** Result set that owns this board row (roster program, else primary). */
  const setForRow = useCallback(
    (rowKey: string) => {
      const student = byId.get(rowKey);
      if (student?.programCode) {
        const match = setByProgram.get(student.programCode);
        if (match) return match;
      }
      return resultSet ?? setsAtClass[0] ?? null;
    },
    [byId, setByProgram, resultSet, setsAtClass],
  );

  const testIdForProgram = useCallback(
    (programCode: string | undefined) => {
      if (programCode) {
        const fromSection = sectionTestIds.find(
          (row) =>
            row.programCode === programCode && !isPlaceholderTestId(row.testId),
        )?.testId;
        if (fromSection) return fromSection.trim();
        const fromSet = setByProgram.get(programCode)?.testId?.trim();
        if (fromSet && !isPlaceholderTestId(fromSet)) return fromSet;
      }
      return classTestId;
    },
    [sectionTestIds, setByProgram, classTestId],
  );

  function save() {
    if (rows.length === 0) {
      toast.error("No students in this class");
      return;
    }
    startTransition(async () => {
      // Split the class table by student program so each ResultSet stays program-scoped.
      const groups = new Map<
        string,
        { program?: string; rows: ResultCell[][]; resultSetId?: string }
      >();
      const fallbackProgram =
        path.program ??
        resultSet?.program ??
        setsAtClass[0]?.program ??
        students[0]?.programCode;

      rows.forEach((row) => {
        const student = byId.get(row.key);
        const program = student?.programCode || fallbackProgram || undefined;
        const key = program ?? "__default__";
        const existing = groups.get(key);
        const cells = row.cells.map((cell, index) =>
          roles[index] === "serial" ? null : toCell(cell),
        );
        if (existing) {
          existing.rows.push(cells);
          return;
        }
        groups.set(key, {
          program,
          rows: [cells],
          resultSetId: (program ? setByProgram.get(program) : undefined)?.id ?? resultSet?.id,
        });
      });

      for (const group of groups.values()) {
        const testId = testIdForProgram(group.program);
        if (!testId) {
          toast.error("No Test ID for this class — add an answer key first");
          return;
        }
        const programFields = resultProgramFields(school, programs, group.program);
        const result = await saveManualResultAction({
          schoolId: path.schoolId,
          ...programFields,
          testId,
          testNumber: path.testNumber,
          classLevel: path.classLevel,
          resultSetId: group.resultSetId,
          columns,
          rows: group.rows.map((cells, position) =>
            cells.map((cell, index) =>
              roles[index] === "serial" ? position + 1 : cell,
            ),
          ),
        });
        if (!result.ok) {
          toast.error(result.message);
          return;
        }
      }
      toast.success("Results saved");
      router.push(backHref);
      router.refresh();
    });
  }

  if (openedStudent) {
    return (
      <StudentDetailView
        student={openedStudent}
        showActions={false}
        performancePortal="admin"
        portal="admin"
      />
    );
  }

  return (
    <>
      <section className="overflow-hidden rounded-2xl border border-brand-100 bg-white shadow-[0_12px_32px_-20px_rgb(25_28_95/0.35)]">
        <header className="flex flex-col gap-3 border-b border-neutral-200 px-3 py-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold break-words text-neutral-900">
              {sectionTestIds.length > 1 ? (
                <>
                  {sectionTestIds.map((row, index) => (
                    <span key={`${row.sectionId ?? "all"}:${row.testId}`}>
                      {index > 0 ? <span className="mx-1.5 text-neutral-300">·</span> : null}
                      {row.sectionName ? (
                        <>
                          Section {row.sectionName} :{" "}
                          <span className="font-mono text-brand-800">{row.testId}</span>
                        </>
                      ) : (
                        <>
                          Test ID{" "}
                          <span className="font-mono text-brand-800">{row.testId}</span>
                        </>
                      )}
                    </span>
                  ))}
                  <span className="mx-1.5 text-neutral-300">·</span>
                </>
              ) : classTestId ? (
                <>
                  Test ID{" "}
                  <span className="font-mono text-brand-800">{classTestId}</span>
                  <span className="mx-1.5 text-neutral-300">·</span>
                </>
              ) : null}
              Test {path.testNumber}
              <span className="mx-1.5 text-neutral-300">·</span>
              Class {path.classLevel}
            </p>
          </div>
          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
            <TableSearch
              value={query}
              onChange={setQuery}
              placeholder="Search students"
              className="w-full min-w-0 flex-1 sm:w-64 sm:flex-none"
            />
            <ClassOmrDownload path={path} count={scans.length} />
            <ClassSheetExports
              target={savedRolls.size ? cardTarget : null}
              omr={path}
              omrCount={scans.length}
            />
            <Button
              type="button"
              size="sm"
              className="h-9 w-full rounded-lg sm:w-auto"
              disabled={pending || rows.length === 0}
              onClick={save}
            >
              {pending ? <Loader2 className="animate-spin" /> : <Save />}
              Save
            </Button>
          </div>
        </header>

        {rows.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-neutral-500 sm:px-6">
            No students in this class yet. Results uses the same list as
            Students — add or import there.
          </p>
        ) : visibleRows.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-neutral-500 sm:px-6">
            No matching students.
          </p>
        ) : (
          <div className="max-h-[70vh] overflow-auto">
            <Table>
              <TableHeader className="sticky top-0 z-10 bg-white">
                <TableRow className="hover:bg-transparent">
                  {columns.map((label, index) => (
                    <TableHead
                      key={`${label}:${index}`}
                      className={cn(
                        "whitespace-pre-line text-xs font-bold uppercase",
                        roles[index] !== "name" && "text-center",
                      )}
                    >
                      {roles[index] === "roll"
                        ? "Reg No"
                        : roles[index] === "class"
                          ? "Class-Sec"
                          : roles[index] === "overallRank"
                            ? "Overall Rank"
                            : roles[index] === "classRank"
                              ? "Class Rank"
                              : roles[index] === "sectionRank"
                                ? "Sec Rank"
                                : label.replace(/\s*\((\d+M?)\)/i, "\n($1)")}
                    </TableHead>
                  ))}
                  <TableHead className="w-14 text-center text-xs font-bold uppercase">
                    <span className="inline-flex flex-col items-center leading-tight">
                      <span>Report</span>
                      <span>Card</span>
                    </span>
                  </TableHead>
                  <TableHead className="text-center text-xs font-bold uppercase">
                    OMR
                  </TableHead>
                  {setsAtClass.length > 0 ? (
                    <TableHead className="text-center text-xs font-bold uppercase">
                      Assign
                    </TableHead>
                  ) : null}
                  {setsAtClass.length > 0 && sheet ? (
                    <TableHead className="w-14 text-center text-xs font-bold uppercase">
                      Delete
                    </TableHead>
                  ) : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleRows.map(({ row, index: rowIndex }) => {
                  const isWalkIn = row.key.startsWith("walk-in:");
                  const sourceRoll = rollCol >= 0 ? cellText(row.cells[rollCol]) : "";
                  const sourceName = nameCol >= 0 ? cellText(row.cells[nameCol]) : "";
                  // Blank/wrong-reg saves are not roster profiles — no name/roll hyperlink,
                  // but they must keep Assign so the operator can bind a registration.
                  const needsAssign = isWalkIn || !foldRoll(sourceRoll);
                  const hasResults = rowHasMarkCells(row.cells, roles);
                  // Reg-only student with marks (name "—"): Assign + reg/name bar to add the name
                  // or move the marks to the right registration.
                  const canFix =
                    needsAssign ||
                    (hasResults && Boolean(foldRoll(sourceRoll)) && isUnnamedStudent(sourceName));
                  // Never show OMR on blank result rows — only when marks exist.
                  const showOmr = hasResults;
                  const rowSet = setForRow(row.key);
                  const rowCardTarget =
                    rowSet && sheet
                      ? { resultSetId: rowSet.id, classLevel: path.classLevel }
                      : null;
                  const sourceMatchIndex = isWalkIn
                    ? row.key.startsWith("walk-in:blank:")
                      ? (blankNameMatchIndex.get(row.key) ?? 0)
                      : 0
                    : 0;
                  const rowScan = scanByRowKey.get(row.key);
                  return (
                  <TableRow key={row.key} onBlur={onRowBlur}>
                    {columns.map((label, index) => {
                      const role = roles[index] ?? null;
                      const editable = isEditable(role, hasSubjects);
                      const value = editable
                        ? row.cells[index]
                        : computed[rowIndex]?.[index];
                      if (editable) {
                        return (
                          <TableCell
                            key={`${label}:${index}`}
                            className="px-1.5 py-1 text-center"
                          >
                            <Input
                              type="text"
                              inputMode={role === null ? "text" : "decimal"}
                              value={cellText(value)}
                              placeholder={role === "total" ? "—" : undefined}
                              onChange={(event) =>
                                setCell(
                                  row.key,
                                  index,
                                  event.currentTarget.value,
                                )
                              }
                              className={cn(
                                "mx-auto h-8 w-[4.4rem] text-center tabular-nums",
                                role === "total" &&
                                  "w-[5.5rem] font-bold text-brand-900",
                              )}
                              aria-label={`${label} for ${cellText(row.cells[roles.indexOf("name")])}`}
                            />
                          </TableCell>
                        );
                      }
                      const shown =
                        role === "percentage" && value != null && value !== ""
                          ? `${cellText(value)}%`
                          : cellText(value);
                      return (
                        <TableCell
                          key={`${label}:${index}`}
                          className={cn(
                            "tabular-nums",
                            role === "name"
                              ? "font-medium text-neutral-950"
                              : "text-center text-neutral-700",
                            role === "total" && "font-bold text-brand-900",
                            role === "percentage" && "text-brand-800",
                          )}
                        >
                          {(role === "name" || role === "roll") &&
                          cellText(value) &&
                          !needsAssign &&
                          !row.key.startsWith("saved:") ? (
                            <ProfileLink onClick={() => openStudent(row.key)}>
                              {cellText(value)}
                            </ProfileLink>
                          ) : (
                            shown || <span className="text-neutral-300">—</span>
                          )}
                        </TableCell>
                      );
                    })}
                    <TableCell className="px-1.5 py-1 text-center">
                      <RankCardCell
                        target={
                          hasResults && foldRoll(sourceRoll) ? rowCardTarget : null
                        }
                        roll={sourceRoll}
                        name={sourceName}
                      />
                    </TableCell>
                    <TableCell className="px-1.5 py-1 text-center">
                      <OmrCell
                        scan={showOmr ? rowScan : undefined}
                        assign={
                          canFix && rowSet
                            ? {
                                resultSetId: rowSet.id,
                                classLevel: path.classLevel,
                                sourceRoll,
                                sourceName,
                                sourceMatchIndex,
                                scanId: rowScan?.id,
                                emptyTargets: emptyTargets.filter(
                                  (student) =>
                                    !rowSet.program || student.programCode === rowSet.program,
                                ),
                                classStudents: students.filter(
                                  (student) =>
                                    !rowSet.program || student.programCode === rowSet.program,
                                ),
                                // Results entry is the admin console only — schools never get this.
                                canAddStudent: Boolean(rowSet.program),
                                schoolId: path.schoolId,
                                programCode: rowSet.program ?? undefined,
                              }
                            : undefined
                        }
                      />
                    </TableCell>
                    {setsAtClass.length > 0 ? (
                      <TableCell className="px-1.5 py-1 text-center">
                        {canFix && rowSet ? (
                          <AssignWalkInRollButton
                            resultSetId={rowSet.id}
                            classLevel={path.classLevel}
                            sourceRoll={sourceRoll}
                            sourceName={sourceName}
                            sourceMatchIndex={sourceMatchIndex}
                            scanId={rowScan?.id}
                            emptyTargets={emptyTargets.filter(
                              (student) =>
                                !rowSet.program || student.programCode === rowSet.program,
                            )}
                            classStudents={students.filter(
                              (student) =>
                                !rowSet.program || student.programCode === rowSet.program,
                            )}
                          />
                        ) : (
                          <span className="text-neutral-300">—</span>
                        )}
                      </TableCell>
                    ) : null}
                    {setsAtClass.length > 0 && sheet ? (
                      <TableCell className="px-1.5 py-1 text-center">
                        {(sourceRoll ? savedRolls.has(foldRoll(sourceRoll)) : isWalkIn) &&
                        rowSet ? (
                          <DeleteStudentResultButton
                            resultSetId={rowSet.id}
                            classLevel={path.classLevel}
                            roll={sourceRoll}
                            name={sourceName}
                            matchIndex={sourceMatchIndex}
                            backHref={backHref}
                          />
                        ) : (
                          <span className="text-neutral-300">—</span>
                        )}
                      </TableCell>
                    ) : null}
                  </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </>
  );
}
