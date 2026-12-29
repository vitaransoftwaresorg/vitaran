import { API_V1_PREFIX } from "@/constants/api";
import { getApiUrl } from "@/config/env";
import { isApiErrorResponse, isApiSuccessResponse } from "@/types/api";

export class ApiError extends Error {
  readonly status: number;
  readonly details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

type ApiRequestOptions = Omit<RequestInit, "body"> & {
  body?: unknown;
};

export function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${getApiUrl()}${API_V1_PREFIX}${normalizedPath}`;
}

function connectionErrorMessage(error: unknown) {
  if (error instanceof Error && error.cause instanceof Error && error.cause.message) {
    return error.cause.message;
  }
  if (error instanceof Error && error.message) return error.message;
  return "network error";
}

function isConnectionError(error: unknown) {
  if (!(error instanceof Error)) return false;
  const cause = error.cause as { code?: string; errors?: Array<{ code?: string }> } | undefined;
  const codes = [cause?.code, ...(cause?.errors ?? []).map((item) => item?.code)];
  return (
    error.message === "fetch failed" ||
    codes.some((code) => code === "ECONNREFUSED" || code === "ECONNRESET")
  );
}

/** The API can refuse connections for a moment while the dev server restarts. */
async function fetchApi(url: string, init: RequestInit) {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 12; attempt++) {
    try {
      return await fetch(url, init);
    } catch (error) {
      lastError = error;
      if (!isConnectionError(error) || attempt === 12) throw error;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  throw lastError;
}

export async function apiClient<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const { body, headers, ...init } = options;
  const requestHeaders = new Headers(headers);

  if (!requestHeaders.has("Accept")) {
    requestHeaders.set("Accept", "application/json");
  }

  // Files and multipart forms are sent as-is; everything else is JSON.
  const isBinary = body instanceof Blob || body instanceof FormData;

  if (body !== undefined && !isBinary && !requestHeaders.has("Content-Type")) {
    requestHeaders.set("Content-Type", "application/json");
  }

  const url = buildApiUrl(path);
  const requestBody = body === undefined ? undefined : isBinary ? body : JSON.stringify(body);

  let response: Response;
  try {
    response = await fetchApi(url, {
      ...init,
      headers: requestHeaders,
      body: requestBody,
    });
  } catch (error) {
    throw new ApiError(`Could not reach the API: ${connectionErrorMessage(error)}`, 503);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const payload: unknown = await response.json().catch(() => undefined);

  if (!response.ok) {
    const errorBody = isApiErrorResponse(payload) ? payload : undefined;
    throw new ApiError(
      errorBody?.error.message ?? response.statusText,
      response.status,
      errorBody?.error.details,
    );
  }

  if (!isApiSuccessResponse<T>(payload)) {
    throw new ApiError("Unexpected API response", response.status);
  }

  return payload.data;
}
