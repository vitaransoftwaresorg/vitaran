export type DataEntryCount = {
  today: number;
  yesterday: number;
  /** Null when no date filter is applied. */
  range: number | null;
  total: number;
};

export type DataEntryDay = {
  date: string;
  schools: number;
  students: number;
  results: number;
};

export type DataEntryStudentGap = {
  code: string;
  name: string;
  missingClasses: number[];
  filledClasses: number[];
};

export type DataEntryResultGap = {
  code: string;
  name: string;
  classes: number[];
};

export type DataEntryProgress = {
  timezone: "Asia/Kolkata";
  today: string;
  yesterday: string;
  range: { from: string | null; to: string | null } | null;
  totalSchools: number;
  daily: DataEntryDay[];
  studentGaps: DataEntryStudentGap[];
  studentGapsTotal: number;
  resultGaps: DataEntryResultGap[];
  resultGapsTotal: number;
  schoolsAdded: DataEntryCount;
  studentsAdded: DataEntryCount;
  topTest: number;
  results: { tests: number; counts: DataEntryCount }[];
};

export type DataEntryRange = { from?: string; to?: string };
