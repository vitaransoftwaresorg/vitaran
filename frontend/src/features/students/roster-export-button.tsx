"use client";

import { useTransition } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { downloadFileName } from "@/utils/download-file-name";
import { downloadReportPdf } from "./report-download";

type RosterExportButtonProps = {
  /** Admin needs school id; school portal uses session. */
  schoolId?: string;
  schoolName?: string;
  /** Omit for all-classes export; set for one class (every section). */
  classLevel?: number;
  variant?: "outline" | "default";
  className?: string;
};

function rosterHref(schoolId: string | undefined, classLevel: number | undefined) {
  const params = new URLSearchParams();
  params.set("download", "1");
  if (classLevel != null) params.set("class", String(classLevel));
  if (schoolId) {
    params.set("school", schoolId);
    return `/admin/schools/students/roster-pdf?${params}`;
  }
  return `/school/students/roster-pdf?${params}`;
}

/** Download a neat roster PDF — all classes, or one class with all sections. */
export function RosterExportButton({
  schoolId,
  schoolName,
  classLevel,
  variant = "outline",
  className,
}: RosterExportButtonProps) {
  const [pending, startTransition] = useTransition();
  const label =
    classLevel != null ? `Export Class ${classLevel}` : "Export all classes";
  // All students → SchoolName.pdf ; class → SchoolName-Class-6.pdf
  const fileName = downloadFileName(
    classLevel != null ? [schoolName, `Class-${classLevel}`] : [schoolName],
    "pdf",
  );

  return (
    <button
      type="button"
      disabled={pending}
      className={cn(
        buttonVariants({ size: "sm", variant }),
        "h-8 gap-1.5 rounded-lg",
        className,
      )}
      onClick={() => {
        startTransition(async () => {
          try {
            await downloadReportPdf(rosterHref(schoolId, classLevel), fileName);
          } catch {
            toast.error(
              classLevel != null
                ? "Could not export this class roster."
                : "Could not export the school roster.",
            );
          }
        });
      }}
    >
      {pending ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
      {label}
    </button>
  );
}
