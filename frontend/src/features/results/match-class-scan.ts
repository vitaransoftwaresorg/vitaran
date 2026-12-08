import type { ClassScan } from "@/types/scan";
import { foldName, foldRoll } from "./result-columns";

/**
 * Map each result row to at most one OMR scan (all schools).
 *
 * Rules:
 * - Real registration → exact roll match only (one scan per roll).
 * - Blank / zero / placeholder roll scans never use "" as a shared key.
 * - Blank scans attach by student name, and each scan is used at most once.
 * - If a roster student has a roll but their OMR was blank, name still matches.
 */
export function matchClassScansToRows(
  scans: ClassScan[],
  rows: Array<{ key: string; roll: string; name: string; blankNameIndex?: number }>,
): Map<string, ClassScan> {
  const byRoll = new Map<string, ClassScan>();
  const blankByName = new Map<string, ClassScan[]>();

  for (const scan of scans) {
    const roll = foldRoll(scan.rollNo);
    if (roll) {
      if (!byRoll.has(roll)) byRoll.set(roll, scan);
      continue;
    }
    const name = foldName(scan.studentName);
    if (!name) continue;
    const list = blankByName.get(name);
    if (list) list.push(scan);
    else blankByName.set(name, [scan]);
  }

  const used = new Set<string>();
  const matched = new Map<string, ClassScan>();

  const takeBlankByName = (rowKey: string, name: string, blankNameIndex?: number) => {
    const folded = foldName(name);
    if (!folded) return;
    const candidates = (blankByName.get(folded) ?? []).filter((scan) => !used.has(scan.id));
    if (candidates.length === 0) return;
    const index = Math.max(0, blankNameIndex ?? 0);
    const scan = candidates[Math.min(index, candidates.length - 1)]!;
    used.add(scan.id);
    matched.set(rowKey, scan);
  };

  for (const row of rows) {
    const roll = foldRoll(row.roll);
    if (roll) {
      const scan = byRoll.get(roll);
      if (scan && !used.has(scan.id)) {
        used.add(scan.id);
        matched.set(row.key, scan);
        continue;
      }
      // Roll present but no roll-OMR — still allow a blank OMR with this name.
      takeBlankByName(row.key, row.name, row.blankNameIndex);
      continue;
    }
    takeBlankByName(row.key, row.name, row.blankNameIndex);
  }

  return matched;
}

/** Blank-roll scans that did not attach to any result row (for enter-board Assign). */
export function unmatchedBlankScans(
  scans: ClassScan[],
  matched: Map<string, ClassScan>,
): ClassScan[] {
  const used = new Set([...matched.values()].map((scan) => scan.id));
  return scans.filter((scan) => !foldRoll(scan.rollNo) && !used.has(scan.id));
}
