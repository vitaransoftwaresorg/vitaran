export type ActiveOmrScan = {
  id: string;
  ownerKey: string;
  actor: "admin" | "school" | "teacher";
  who: string;
  schoolName: string | null;
  program: string | null;
  testId: string;
  classLevel: number | null;
  mode: "pdf" | "camera" | "both";
  status: "reading" | "unsaved";
  previewCount: number;
  batchId: string | null;
  fileName: string | null;
  pageCount: number | null;
  done: number | null;
};

export type ActiveOmrResetResult = {
  clearedBatches: number;
  clearedPreviews: number;
  message: string;
};
