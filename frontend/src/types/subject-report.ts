export type SubjectReportRow = {
  studentId: string;
  rollNo: string;
  name: string;
  sectionName: string | null;
  scores: Record<number, number | null>;
  average: number | null;
};

export type SubjectReport = {
  classLevel: number;
  tests: number[];
  rows: SubjectReportRow[];
  testAverages: Record<number, number | null>;
  overallAverage: number | null;
};
