export type SubjectReportScore = {
  marks: number | null;
  max: number | null;
  percentage: number | null;
};

export type SubjectReportOption = {
  code: string;
  label: string;
};

export type SubjectReportRow = {
  studentId: string;
  rollNo: string;
  name: string;
  sectionName: string | null;
  scores: Record<number, SubjectReportScore | null>;
  average: SubjectReportScore | null;
};

export type SubjectReport = {
  classLevel: number;
  subject?: string;
  subjects?: SubjectReportOption[];
  tests: number[];
  /** Paper/subject max per test — shown in the column heading only. */
  testMaxes?: Record<number, number | null>;
  rows: SubjectReportRow[];
  testAverages: Record<number, SubjectReportScore | null>;
  overallAverage: SubjectReportScore | null;
};
