import { displaySectionName } from "@/features/schools/section-label";
import type { ResultCell } from "@/types/result";
import { roundMarks } from "@/types/scan";

/** Mirrors backend `utils/result-columns.ts` so the class table can show totals and ranks live. */
export type ColumnRole =
  | "serial"
  | "roll"
  | "name"
  | "class"
  | "section"
  | "total"
  | "percentage"
  | "sectionRank"
  | "classRank"
  | "overallRank"
  | "subject"
  | null;

/** Optional totals from other sheets when filling class / overall ranks. */
export type RankPeerTotals = {
  /** Same school, other program sheets for this test + class. */
  otherClassTotals?: Array<number | null>;
  /** Every other sheet for this test + class (any school / program). */
  otherOverallTotals?: Array<number | null>;
};

const KNOWN_SUBJECT = /\bmath|\bphys|\bchem|\bbio|\bscience|\benglish|\bsocial|\bhindi|\btelugu|\bgk\b/i;

const foldLabel = (label: string) => label.replaceAll("\n", " ").replace(/\s+/g, " ").trim().toLowerCase();

/** True for empty / placeholder / all-zero regs — never a unique student key. */
export function isBlankRoll(value: ResultCell | undefined) {
  const raw = String(value ?? "").trim();
  if (!raw || raw === "-" || raw === "—" || raw === "–") return true;
  const digits = raw.replace(/\D/g, "");
  return digits.length === 0 || /^0+$/.test(digits);
}

export const foldRoll = (value: ResultCell | undefined) => {
  if (isBlankRoll(value)) return "";
  return String(value ?? "").trim().toUpperCase().replace(/\s+/g, "");
};
/** Collapse name spacing/case so OMR walk-ins can match the roster student. */
export const foldName = (value: ResultCell | undefined) =>
  String(value ?? "").replaceAll("\n", " ").replace(/\s+/g, " ").trim().toLowerCase();

/** Require the M suffix so "(100)" on unrelated labels is not treated as marks. */
export function maxFromLabel(label: string) {
  const match = foldLabel(label).match(/\((\d+(?:\.\d+)?)\s*m\)/i);
  return match ? Number(match[1]) : null;
}

/** Each subject is out of 100 for entry / percentage (not question count). */
export const SUBJECT_PAPER_MAX = 100;

/** Subject max from its header, else 100. */
export function subjectMaxMarks(columns: string[], column: number) {
  const fromLabel = maxFromLabel(columns[column]!);
  if (fromLabel != null && fromLabel > 0) return fromLabel;
  const roles = columns.map(columnRole);
  if (roles[column] !== "subject") return null;
  return SUBJECT_PAPER_MAX;
}

/** Prepend S.No when a sheet/template has no serial column. */
export function ensureSerialColumn(columns: string[], rows: ResultCell[][]) {
  if (columns.some((label) => columnRole(label) === "serial")) {
    return { columns, rows };
  }
  return {
    columns: ["S.No", ...columns],
    rows: rows.map((row, position) => [position + 1, ...row]),
  };
}

/**
 * Older sheets labeled the in-class rank "Overall Rank" — rename before role detection.
 */
export function normalizeRankHeaders(columns: string[]): string[] {
  const folded = columns.map((label) => foldLabel(label));
  const hasClass = folded.some((text) => /class\s*rank/.test(text));
  if (hasClass) return columns;
  return columns.map((label) =>
    /overall\s*rank|^rank$/.test(foldLabel(label)) ? "Class Rank" : label,
  );
}

/**
 * Ensure Section Rank + Class Rank + Overall Rank exist.
 * Fills ranks from totals when the column was missing on the stored sheet.
 * Single-section classes get matching section + class ranks.
 */
export function ensureRankColumns(
  columns: string[],
  rows: ResultCell[][],
  classLevel: number,
  peers?: RankPeerTotals,
) {
  const withSerial = ensureSerialColumn(normalizeRankHeaders(columns), rows);
  let next = [...withSerial.columns];
  let padded = withSerial.rows.map((row) => next.map((_, index) => row[index] ?? null));
  const roles = next.map(columnRole);
  if (!roles.includes("total")) {
    return { columns: next, rows: computeRows(next, padded, classLevel, peers) };
  }
  const suffix = [
    ...(roles.includes("sectionRank") ? [] : ["Section Rank"]),
    ...(roles.includes("classRank") ? [] : ["Class Rank"]),
    ...(roles.includes("overallRank") ? [] : ["Overall Rank"]),
  ];
  // Always re-rank (including peer totals) even when columns already exist.
  if (suffix.length > 0) {
    next = [...next, ...suffix];
    padded = padded.map((row) => [...row, ...suffix.map(() => null)]);
  }
  return { columns: next, rows: computeRows(next, padded, classLevel, peers) };
}

export function columnRole(label: string): ColumnRole {
  const text = foldLabel(label);
  if (/^((s|sl|sr)\.?\s*no\.?|serial(\s*(no\.?|number))?|#)$/.test(text)) return "serial";
  if (/section\s*rank/.test(text)) return "sectionRank";
  if (/class\s*rank/.test(text)) return "classRank";
  if (/overall\s*rank|^rank$/.test(text)) return "overallRank";
  if (/^(roll|regd?\.?\s*no|registration)/.test(text)) return "roll";
  if (/name/.test(text)) return "name";
  if (/^class$/.test(text)) return "class";
  if (/^section$/.test(text)) return "section";
  if (/^total/.test(text)) return "total";
  if (/percent|^%$/.test(text)) return "percentage";
  if (KNOWN_SUBJECT.test(text) || maxFromLabel(label) != null) return "subject";
  return null;
}

export function numberCell(value: ResultCell | undefined) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value == null || typeof value === "boolean") return null;
  const text = value.trim();
  if (!text) return null;
  const parsed = Number(text);
  return Number.isNaN(parsed) ? null : parsed;
}

export function identityCell(
  role: ColumnRole,
  student: { rollNo: string; name: string; classLevel: number; sectionName: string | null },
): ResultCell | undefined {
  const section = displaySectionName(student.sectionName);
  if (role === "roll") return student.rollNo;
  if (role === "name") return student.name;
  if (role === "class") return `${student.classLevel}-${section}`;
  if (role === "section") return section;
  return undefined;
}

/** Fills serial numbers, total, percentage and ranks in place order (no sorting). */
export function computeRows(
  columns: string[],
  rows: ResultCell[][],
  classLevel: number,
  peers?: RankPeerTotals,
) {
  const normalized = normalizeRankHeaders(columns);
  const roles = normalized.map(columnRole);
  const subjectCols = roles.flatMap((role, index) => (role === "subject" ? [index] : []));
  const totalCol = roles.indexOf("total");
  const percentCol = roles.indexOf("percentage");
  const sectionCol = roles.indexOf("section");
  const classCol = roles.indexOf("class");
  const sectionRankCol = roles.indexOf("sectionRank");
  const classRankCol = roles.indexOf("classRank");
  const overallRankCol = roles.indexOf("overallRank");
  const serialCol = roles.indexOf("serial");
  // Percentage is always out of 100 marks × subject count — never the old 25M headers.
  const totalMax =
    subjectCols.length > 0
      ? subjectCols.length * SUBJECT_PAPER_MAX
      : (totalCol >= 0 ? maxFromLabel(normalized[totalCol]!) : null) ?? 0;

  const filled = rows.map((source, position) => {
    const row = normalized.map((_, index) => source[index] ?? null);
    if (serialCol >= 0) row[serialCol] = position + 1;
    if (totalCol < 0) return row;
    const marks = subjectCols.map((index) => numberCell(row[index]));
    const takenCount = marks.filter((mark) => mark != null).length;
    // Null subject = not on this student’s exam pattern — % out of attempted papers only.
    const rowMax = takenCount > 0 ? takenCount * SUBJECT_PAPER_MAX : totalMax;
    if (marks.some((mark) => mark != null)) {
      row[totalCol] = roundMarks(marks.reduce<number>((sum, mark) => sum + (mark ?? 0), 0));
    }
    const total = numberCell(row[totalCol]);
    if (percentCol >= 0) {
      row[percentCol] = total != null && rowMax > 0 ? Math.round((total / rowMax) * 10000) / 100 : null;
    }
    return row;
  });
  if (totalCol < 0) return filled;

  const sectionOf = (row: ResultCell[]) => {
    if (sectionCol >= 0) return displaySectionName(String(row[sectionCol] ?? ""));
    if (classCol >= 0) {
      return displaySectionName(String(row[classCol] ?? "").replace(String(classLevel), "").replace(/[^a-z]/gi, ""));
    }
    return displaySectionName(null);
  };

  /** Competition rank: 1 + count of strictly higher totals (O(n log n), not O(n²)). */
  const competitionRanks = (totals: Array<number | null>): Array<number | null> => {
    const counts = new Map<number, number>();
    for (const total of totals) {
      if (total == null) continue;
      counts.set(total, (counts.get(total) ?? 0) + 1);
    }
    const ordered = [...counts.keys()].sort((a, b) => b - a);
    const better = new Map<number, number>();
    let seen = 0;
    for (const total of ordered) {
      better.set(total, seen);
      seen += counts.get(total) ?? 0;
    }
    return totals.map((total) => (total == null ? null : (better.get(total) ?? 0) + 1));
  };

  const competitionRankAmong = (total: number | null, pool: Array<number | null>) => {
    if (total == null) return null;
    let better = 0;
    for (const other of pool) {
      if (other != null && other > total) better += 1;
    }
    return better + 1;
  };

  const localTotals = filled.map((row) => numberCell(row[totalCol]));
  const classPool = [...(peers?.otherClassTotals ?? []), ...localTotals];
  const overallPool = [...(peers?.otherOverallTotals ?? []), ...localTotals];
  const classRanks =
    classRankCol >= 0
      ? localTotals.map((total) => competitionRankAmong(total, classPool))
      : null;
  // Recompute overall only when peer totals were supplied (enter board).
  // View sheets keep the server-written all-schools overall ranks.
  const overallRanks =
    overallRankCol >= 0
      ? peers != null
        ? localTotals.map((total) => competitionRankAmong(total, overallPool))
        : filled.map((row) => numberCell(row[overallRankCol]))
      : null;

  const sectionRanks: Array<number | null> | null =
    sectionRankCol >= 0 ? new Array(filled.length).fill(null) : null;
  if (sectionRanks) {
    const bySection = new Map<string, number[]>();
    filled.forEach((row, index) => {
      const key = sectionOf(row);
      const list = bySection.get(key);
      if (list) list.push(index);
      else bySection.set(key, [index]);
    });
    for (const indexes of bySection.values()) {
      const ranks = competitionRanks(indexes.map((index) => localTotals[index]!));
      indexes.forEach((index, i) => {
        sectionRanks[index] = ranks[i]!;
      });
    }
  }

  return filled.map((row, index) => {
    const next = [...row];
    if (classRanks) next[classRankCol] = classRanks[index]!;
    if (overallRanks) next[overallRankCol] = overallRanks[index]!;
    if (sectionRanks) next[sectionRankCol] = sectionRanks[index]!;
    return next;
  });
}
