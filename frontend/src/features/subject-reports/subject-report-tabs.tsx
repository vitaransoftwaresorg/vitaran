"use client";

import Link from "next/link";
import type { SubjectReportOption } from "@/types/subject-report";
import { cn } from "@/lib/utils";
import { DEFAULT_SUBJECT_REPORT_TABS } from "./subject-tabs";

type SubjectReportTabsProps = {
  basePath: string;
  classLevel: number;
  schoolId?: string;
  /** When false, omit `school=` from links (school / teacher portals). */
  includeSchoolParam?: boolean;
  subjects?: SubjectReportOption[] | null;
  active?: string | null;
};

/** Subject filter pills — use in PageHeader actions (same row as the title). */
export function SubjectReportTabs({
  basePath,
  classLevel,
  schoolId,
  includeSchoolParam = true,
  subjects,
  active,
}: SubjectReportTabsProps) {
  const tabs = subjects && subjects.length > 0 ? subjects : DEFAULT_SUBJECT_REPORT_TABS;
  const current = active || tabs[0]?.code || "ALL";

  const hrefFor = (code: string) => {
    const params = new URLSearchParams();
    if (includeSchoolParam && schoolId) params.set("school", schoolId);
    params.set("class", String(classLevel));
    if (code && code !== "ALL") params.set("subject", code);
    const qs = params.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {tabs.map((tab) => {
        const isActive = tab.code === current;
        return (
          <Link
            key={tab.code}
            href={hrefFor(tab.code)}
            className={cn(
              "rounded-xl border px-3 py-2 text-center text-sm font-semibold whitespace-nowrap transition",
              isActive
                ? "border-brand-800 bg-brand-900 text-white shadow-sm"
                : "border-brand-100 bg-white text-brand-900 hover:border-brand-300 hover:bg-brand-50",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}
