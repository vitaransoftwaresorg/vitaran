import "server-only";
import { adminApi, adminFetch } from "@/services/admin-api";
import { apiClient } from "@/services/api-client";
import type { DataEntryProgress, DataEntryRange } from "@/types/data-entry";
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

export function getDataEntryProgress(range: DataEntryRange = {}) {
  const params = new URLSearchParams();
  if (range.from) params.set("from", range.from);
  if (range.to) params.set("to", range.to);
  const qs = params.toString();
  return adminApi<DataEntryProgress>(`/admin/settings/data-entry${qs ? `?${qs}` : ""}`);
}

/** PDF of schools still waiting on students or results. */
export function fetchPendingSchoolsPdf(kind: "students" | "results") {
  return adminFetch(`/admin/settings/data-entry/pending-pdf?kind=${kind}`);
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