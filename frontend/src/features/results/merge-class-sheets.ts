import type { ResultCell, ResultSet, ResultSheet } from "@/types/result";

/** Result sets for the same school + test that include this class (any program). */
export function resultSetsForClass(
  all: ResultSet[],
  seed: ResultSet,
  classLevel: number,
) {
  return all.filter(
    (set) =>
      set.school.id === seed.school.id &&
      set.testNumber === seed.testNumber &&
      set.classes.some((row) => row.classLevel === classLevel),
  );
}


function foldRoll(value: unknown) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "");
}

function foldName(value: unknown) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function colIndex(columns: string[], match: (label: string) => boolean) {
  return columns.findIndex((label) => match(label.trim().toLowerCase()));
}

/** Merge several program sheets for the same class into one table (all sections). */
export function mergeClassSheets(sheets: ResultSheet[]): ResultSheet | null {
  const live = sheets.filter((sheet) => sheet.rows.length > 0 || sheet.columns.length > 0);
  if (live.length === 0) return null;
  if (live.length === 1) return live[0]!;

  const primary = live[0]!;
  const columns = primary.columns;
  const rollCol = colIndex(columns, (label) => /^(reg|roll)/.test(label) || label.includes("regd"));
  const nameCol = colIndex(
    columns,
    (label) => label.includes("candidate") || label === "name" || label.includes("student"),
  );

  const byKey = new Map<string, ResultCell[]>();
  const order: string[] = [];

  for (const sheet of live) {
    const sheetRoll = colIndex(
      sheet.columns,
      (label) => /^(reg|roll)/.test(label) || label.includes("regd"),
    );
    const sheetName = colIndex(
      sheet.columns,
      (label) => label.includes("candidate") || label === "name" || label.includes("student"),
    );
    for (const row of sheet.rows) {
      // Remap into primary column order when headers match by label.
      const aligned =
        sheet.columns.length === columns.length &&
        sheet.columns.every((label, index) => label === columns[index])
          ? [...row]
          : columns.map((label) => {
              const index = sheet.columns.indexOf(label);
              return index >= 0 ? (row[index] ?? null) : null;
            });
      const roll = foldRoll(aligned[sheetRoll >= 0 ? rollCol : sheetRoll] ?? row[sheetRoll] ?? "");
      const name = foldName(aligned[nameCol >= 0 ? nameCol : sheetName] ?? row[sheetName] ?? "");
      const key = roll || (name ? `name:${name}` : `row:${order.length}`);
      if (!byKey.has(key)) order.push(key);
      byKey.set(key, aligned);
    }
  }

  const rows = order.map((key) => byKey.get(key)!);
  const rowCount = rows.length;
  const published = live.every((sheet) => sheet.published);
  const latest = live.reduce((a, b) => (a.updatedAt >= b.updatedAt ? a : b));

  return {
    ...primary,
    classLevel: primary.classLevel,
    label: primary.label || `Class ${primary.classLevel}`,
    rowCount,
    rows,
    columns,
    caption: primary.caption,
    published,
    publishedAt: published ? latest.publishedAt : null,
    updatedAt: latest.updatedAt,
    sectionTestIds: live.flatMap((sheet) => sheet.sectionTestIds ?? []),
  };
}
