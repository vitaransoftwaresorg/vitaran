"use client";

import { useState } from "react";
import {
  Award,
  ChevronDown,
  Download,
  FileDown,
  FileSpreadsheet,
  FileText,
  Loader2,
  MessageSquareText,
  Printer,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { printPdf } from "@/features/answer-keys/print-pdf";
import { downloadFileName } from "@/utils/download-file-name";
import { RESULTS_PATH } from "./constants";
import { downloadClassOmrFolder } from "./omr-files";
import { classResultHref, rankCardHref, useCacheBuster } from "./rank-card-files";
import { downloadSectionResultFiles, type SectionFileFormat } from "./section-results-download";

type CardTarget = {
  resultSetId: string;
  classLevel: number;
  basePath?: string;
  schoolName?: string;
  programLabel?: string;
  testNumber?: number;
  testId?: string;
};

type OmrPath = {
  schoolId: string;
  testNumber: number;
  classLevel: number;
  program?: string;
};

function openDownload(href: string) {
  window.open(href, "_blank", "noopener,noreferrer");
}

function classFileHref(target: CardTarget, file: "class-excel" | "marks-message") {
  const query = new URLSearchParams({
    set: target.resultSetId,
    class: String(target.classLevel),
    download: "1",
    v: String(Date.now()),
  });
  return `${target.basePath ?? RESULTS_PATH}/${file}?${query}`;
}

/**
 * One Export control for class result sheets — keeps mobile toolbars usable.
 * Results come as PDF or Excel, for the whole class or one file per section.
 * The marks + message sheet is admin only.
 */
export function ClassSheetExports({
  target,
  omr,
  omrCount,
  excelHref,
  showExcel = false,
}: {
  target: CardTarget | null;
  omr?: OmrPath | null;
  omrCount?: number;
  excelHref?: string;
  showExcel?: boolean;
}) {
  const [printing, setPrinting] = useState<"results" | "cards" | null>(null);
  const [savingSections, setSavingSections] = useState<SectionFileFormat | null>(null);
  const disabled = !target;
  const basePath = target?.basePath ?? RESULTS_PATH;
  // Public pages pass no target (basePath falls back to admin) — never show admin items there.
  const isAdmin = target != null && basePath === RESULTS_PATH;
  const fresh = useCacheBuster();
  const cardsHref = target ? rankCardHref(target, { format: "pdf", fresh }) : "#";
  const cardsDownload = target
    ? rankCardHref(target, { format: "pdf", download: true, fresh })
    : "#";
  const resultHref = target ? classResultHref(target, true, { fresh }) : "#";
  const resultName = target
    ? downloadFileName(
        [
          "Results",
          target.schoolName,
          target.programLabel,
          `Class-${target.classLevel}`,
          target.testNumber != null ? `Test-${target.testNumber}` : null,
          target.testId,
        ],
        "pdf",
      )
    : "results.pdf";
  const cardsName = target
    ? downloadFileName(
        [
          "Report-Cards",
          target.schoolName,
          target.programLabel,
          `Class-${target.classLevel}`,
          target.testNumber != null ? `Test-${target.testNumber}` : null,
          target.testId,
        ],
        "pdf",
      )
    : "report-cards.pdf";

  const saveSections = (format: SectionFileFormat) => {
    if (!target || savingSections) return;
    setSavingSections(format);
    void downloadSectionResultFiles(target, format).finally(() => setSavingSections(null));
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled && !(showExcel && excelHref)}
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 shrink-0 rounded-lg"
            title={disabled ? "Save results first" : "Export class files"}
          >
            <Download className="size-4" />
            <span className="hidden sm:inline">Export</span>
            <ChevronDown className="size-3.5 opacity-60" />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="min-w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Results · PDF</DropdownMenuLabel>
          <DropdownMenuItem
            disabled={disabled}
            onClick={() => {
              if (!target) return;
              setPrinting("results");
              printPdf(resultHref, () => setPrinting(null), resultName);
            }}
          >
            {printing === "results" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Printer className="size-4" />
            )}
            Print result PDF
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={disabled}
            onClick={() => openDownload(resultHref)}
            title="Single PDF with every section together"
          >
            <FileText className="size-4" />
            Full class PDF
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={disabled || savingSections != null}
            onClick={() => saveSections("pdf")}
            title="Zip with one PDF per section"
          >
            {savingSections === "pdf" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <FileDown className="size-4" />
            )}
            Section-wise PDFs (zip)
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Results · Excel</DropdownMenuLabel>
          <DropdownMenuItem
            disabled={disabled}
            onClick={() => {
              if (target) openDownload(classFileHref(target, "class-excel"));
            }}
            title="One sheet with every section, in class-rank order"
          >
            <FileSpreadsheet className="size-4" />
            Full class Excel
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={disabled || savingSections != null}
            onClick={() => saveSections("excel")}
            title="Zip with one Excel file per section, in section-rank order"
          >
            {savingSections === "excel" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <FileSpreadsheet className="size-4" />
            )}
            Section-wise Excel (zip)
          </DropdownMenuItem>
          {showExcel && excelHref ? (
            <DropdownMenuItem onClick={() => openDownload(excelHref)} title="The sheet as saved or uploaded">
              <FileDown className="size-4" />
              Saved sheet (Excel)
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuGroup>
        {isAdmin ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Admin</DropdownMenuLabel>
              <DropdownMenuItem
                disabled={disabled}
                onClick={() => {
                  if (target) openDownload(classFileHref(target, "marks-message"));
                }}
                title="Every student with parent phone, exam date, marks and a ready message"
              >
                <MessageSquareText className="size-4" />
                Marks + message (Excel)
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Report cards</DropdownMenuLabel>
          <DropdownMenuItem
            disabled={disabled}
            onClick={() => {
              if (!target) return;
              setPrinting("cards");
              printPdf(cardsHref, () => setPrinting(null), cardsName);
            }}
          >
            {printing === "cards" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Printer className="size-4" />
            )}
            Print report cards
          </DropdownMenuItem>
          <DropdownMenuItem disabled={disabled} onClick={() => openDownload(cardsDownload)}>
            <Award className="size-4" />
            Download report cards
          </DropdownMenuItem>
        </DropdownMenuGroup>
        {omr ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={!omrCount}
              onClick={() => {
                void downloadClassOmrFolder(omr, { basePath });
              }}
            >
              <FileDown className="size-4" />
              Scanned OMRs
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
