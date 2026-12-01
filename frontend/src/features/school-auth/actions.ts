"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { unstable_rethrow } from "next/navigation";
import {
  RETURN_TO_COOKIE,
  SCHOOL_HOME_PATH,
  SCHOOL_SESSION_COOKIE,
} from "@/constants/auth";
import { attemptLogin } from "@/features/auth/attempt-login";
import type { LoginFormState } from "@/features/auth/schema";
import { ApiError } from "@/services/api-client";
import { changeSchoolPassword, loginSchool } from "@/services/auth";
import { schoolLoginSchema } from "./schema";
import { createSchoolSession, deleteSchoolSession } from "./session";

export async function schoolLogin(
  _state: LoginFormState,
  formData: FormData,
): Promise<LoginFormState> {
  const failure = await attemptLogin(formData, schoolLoginSchema, async (credentials) => {
    const { token, expiresAt } = await loginSchool(credentials);
    await createSchoolSession(token, expiresAt);
  });
  if (failure) return failure;

  const cookieStore = await cookies();
  cookieStore.delete(RETURN_TO_COOKIE);
  redirect(SCHOOL_HOME_PATH);
}

export async function schoolLogout() {
  await deleteSchoolSession();
  redirect("/");
}

export async function changeSchoolPasswordAction(input: {
  currentPassword: string;
  newPassword: string;
}) {
  try {
    const token = (await cookies()).get(SCHOOL_SESSION_COOKIE)?.value;
    if (!token) return { ok: false as const, message: "Session expired. Sign in again." };
    const result = await changeSchoolPassword(token, input);
    await createSchoolSession(result.token, result.expiresAt);
    return { ok: true as const };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) return { ok: false as const, message: error.message };
    return { ok: false as const, message: "Could not change password." };
  }
}
