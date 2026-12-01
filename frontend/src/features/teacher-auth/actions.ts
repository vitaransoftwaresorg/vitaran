"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { unstable_rethrow } from "next/navigation";
import {
  RETURN_TO_COOKIE,
  TEACHER_HOME_PATH,
  TEACHER_SESSION_COOKIE,
} from "@/constants/auth";
import { attemptLogin } from "@/features/auth/attempt-login";
import type { LoginFormState } from "@/features/auth/schema";
import { schoolLoginSchema } from "@/features/school-auth/schema";
import { ApiError } from "@/services/api-client";
import { changeTeacherPassword, loginTeacher } from "@/services/auth";
import { createTeacherSession, deleteTeacherSession } from "./session";

export async function teacherLogin(
  _state: LoginFormState,
  formData: FormData,
): Promise<LoginFormState> {
  const failure = await attemptLogin(formData, schoolLoginSchema, async (credentials) => {
    const { token, expiresAt } = await loginTeacher(credentials);
    await createTeacherSession(token, expiresAt);
  });
  if (failure) return failure;

  const cookieStore = await cookies();
  cookieStore.delete(RETURN_TO_COOKIE);
  redirect(TEACHER_HOME_PATH);
}

export async function teacherLogout() {
  await deleteTeacherSession();
  redirect("/");
}

export async function changeTeacherPasswordAction(input: {
  currentPassword: string;
  newPassword: string;
}) {
  try {
    const token = (await cookies()).get(TEACHER_SESSION_COOKIE)?.value;
    if (!token) return { ok: false as const, message: "Session expired. Sign in again." };
    const result = await changeTeacherPassword(token, input);
    await createTeacherSession(result.token, result.expiresAt);
    return { ok: true as const };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) return { ok: false as const, message: error.message };
    return { ok: false as const, message: "Could not change password." };
  }
}
