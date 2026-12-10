"use server";

import { unstable_rethrow } from "next/navigation";
import { ApiError } from "@/services/api-client";
import {
  diagnoseLogin,
  getDataEntryProgress,
  listActiveOmrScans,
  resetActiveOmrScan,
  resetLoginSessions,
  updateAdminSettings,
} from "@/services/settings";
import type { DataEntryRange } from "@/types/data-entry";
import type { LoginDiagnoseAccountType } from "@/types/login-diagnose";
import type { UpdateAppSettingsInput } from "@/types/settings";

export async function saveAdminSettingsAction(input: UpdateAppSettingsInput) {
  try {
    const settings = await updateAdminSettings(input);
    // No revalidatePath — any revalidate refreshes this page and blinks every toggle.
    // Public / portal clients pick up changes via /public-live settings SSE.
    return { ok: true as const, settings };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) return { ok: false as const, message: error.message };
    return { ok: false as const, message: "Could not save settings." };
  }
}

export async function getDataEntryProgressAction(range: DataEntryRange) {
  try {
    const progress = await getDataEntryProgress(range);
    return { ok: true as const, progress };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) return { ok: false as const, message: error.message };
    return { ok: false as const, message: "Could not load data entry progress." };
  }
}

export async function diagnoseLoginAction(type: LoginDiagnoseAccountType, query: string) {
  try {
    const account = await diagnoseLogin(type, query);
    return { ok: true as const, account };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) return { ok: false as const, message: error.message };
    return { ok: false as const, message: "Could not look up that account." };
  }
}

export async function resetLoginSessionsAction(type: LoginDiagnoseAccountType, id: string) {
  try {
    const result = await resetLoginSessions(type, id);
    return { ok: true as const, message: result.message };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) return { ok: false as const, message: error.message };
    return { ok: false as const, message: "Could not reset sessions." };
  }
}

export async function listActiveOmrScansAction() {
  try {
    const scans = await listActiveOmrScans();
    return { ok: true as const, scans };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) return { ok: false as const, message: error.message };
    return { ok: false as const, message: "Could not load active OMR scans." };
  }
}

export async function resetActiveOmrScanAction(input: {
  ownerKey: string;
  testId: string;
  classLevel?: number | null;
}) {
  try {
    const result = await resetActiveOmrScan(input);
    return { ok: true as const, message: result.message };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) return { ok: false as const, message: error.message };
    return { ok: false as const, message: "Could not reset that OMR scan." };
  }
}
