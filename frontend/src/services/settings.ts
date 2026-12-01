import "server-only";
import { adminApi } from "@/services/admin-api";
import { apiClient } from "@/services/api-client";
import type {
  LoginDiagnoseAccount,
  LoginDiagnoseAccountType,
  LoginDiagnoseResetResult,
} from "@/types/login-diagnose";
import type { AppSettings, PublicSettings, UpdateAppSettingsInput } from "@/types/settings";

export function getPublicSettings() {
  return apiClient<PublicSettings>("/settings", { cache: "no-store" });
}

export function getAdminSettings() {
  return adminApi<AppSettings>("/admin/settings");
}

export function updateAdminSettings(input: UpdateAppSettingsInput) {
  return adminApi<AppSettings>("/admin/settings", {
    method: "PATCH",
    body: input,
  });
}

export function diagnoseLogin(type: LoginDiagnoseAccountType, query: string) {
  const params = new URLSearchParams({ type, query });
  return adminApi<LoginDiagnoseAccount>(`/admin/settings/login-diagnose?${params}`);
}

export function resetLoginSessions(type: LoginDiagnoseAccountType, id: string) {
  return adminApi<LoginDiagnoseResetResult>("/admin/settings/login-diagnose/reset", {
    method: "POST",
    body: { type, id },
  });
}