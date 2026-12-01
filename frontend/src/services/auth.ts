import "server-only";
import { apiClient } from "@/services/api-client";
import type {
  AdminLoginResult,
  AdminProfile,
  GoogleLoginResult,
  SchoolLoginResult,
  TeacherLoginResult,
} from "@/types/auth";
import type { HeadOfficeAccount, HeadOfficeLoginResult } from "@/types/head-office-portal";
import type { SchoolAccount } from "@/types/school";
import type { TeacherAccount } from "@/types/teacher";

const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` });

export function loginAdmin(credentials: { email: string; password: string }) {
  return apiClient<AdminLoginResult>("/auth/login", {
    method: "POST",
    body: credentials,
    cache: "no-store",
  });
}

export async function fetchCurrentAdmin(token: string): Promise<AdminProfile> {
  const { admin } = await apiClient<{ admin: AdminProfile }>("/auth/me", {
    headers: authHeader(token),
    cache: "no-store",
  });
  return admin;
}

/** `identifier` is the school's login email or phone number. */
export function loginSchool(credentials: { identifier: string; password: string }) {
  return apiClient<SchoolLoginResult>("/auth/school/login", {
    method: "POST",
    body: credentials,
    cache: "no-store",
  });
}

export async function fetchCurrentSchool(token: string): Promise<SchoolAccount> {
  const { school } = await apiClient<{ school: SchoolAccount }>("/auth/school/me", {
    headers: authHeader(token),
    cache: "no-store",
  });
  return school;
}

/** `identifier` is the teacher's login email or phone number. */
export function loginTeacher(credentials: { identifier: string; password: string }) {
  return apiClient<TeacherLoginResult>("/auth/teacher/login", {
    method: "POST",
    body: credentials,
    cache: "no-store",
  });
}

export async function fetchCurrentTeacher(token: string): Promise<TeacherAccount> {
  const { teacher } = await apiClient<{ teacher: TeacherAccount }>("/auth/teacher/me", {
    headers: authHeader(token),
    cache: "no-store",
  });
  return teacher;
}

/** `identifier` is the head office login email or phone number. */
export function loginHeadOffice(credentials: { identifier: string; password: string }) {
  return apiClient<HeadOfficeLoginResult>("/auth/head-office/login", {
    method: "POST",
    body: credentials,
    cache: "no-store",
  });
}

export async function fetchCurrentHeadOffice(token: string): Promise<HeadOfficeAccount> {
  const { office } = await apiClient<{ office: HeadOfficeAccount }>("/auth/head-office/me", {
    headers: authHeader(token),
    cache: "no-store",
  });
  return office;
}

/** Exchange a Google ID token for the existing portal JWT. Never creates an account. */
export function loginWithGoogle(idToken: string, portal: "school") {
  return apiClient<GoogleLoginResult>("/auth/google", {
    method: "POST",
    body: { idToken, portal },
    cache: "no-store",
  });
}

export function changeSchoolPassword(
  token: string,
  input: { currentPassword: string; newPassword: string },
) {
  return apiClient<SchoolLoginResult>("/auth/school/change-password", {
    method: "POST",
    body: input,
    headers: authHeader(token),
    cache: "no-store",
  });
}

export function changeTeacherPassword(
  token: string,
  input: { currentPassword: string; newPassword: string },
) {
  return apiClient<TeacherLoginResult>("/auth/teacher/change-password", {
    method: "POST",
    body: input,
    headers: authHeader(token),
    cache: "no-store",
  });
}

export function requestForgotPasswordOtp(input: { email: string }) {
  return apiClient<{
    ok: true;
    message: string;
    email: string;
    emailMasked: string;
  }>("/auth/forgot-password", {
    method: "POST",
    body: input,
  });
}

export function verifyForgotPasswordOtp(email: string, otp: string) {
  return apiClient<{ ok: true; role: "school" | "teacher"; message: string }>(
    "/auth/forgot-password/verify",
    {
      method: "POST",
      body: { email, otp },
    },
  );
}
