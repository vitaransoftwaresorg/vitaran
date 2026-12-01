export type LoginDiagnoseAccountType =
  | "school"
  | "teacher"
  | "head_office"
  | "admin_employee";

export type LoginDiagnoseAccount = {
  type: LoginDiagnoseAccountType;
  id: string;
  name: string;
  email: string | null;
  code: string | null;
  phone: string | null;
  status: string;
  hasPassword: boolean;
  canResetSessions: boolean;
  note: string;
};

export type LoginDiagnoseResetResult = {
  ok: true;
  message: string;
};
