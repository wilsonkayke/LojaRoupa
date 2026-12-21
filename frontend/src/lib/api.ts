import { adminConfig } from "../config/admin";

/** Why a request failed, in terms the UI can act on. */
export type ApiErrorKind =
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "validation"
  | "server"
  | "network";

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    readonly status: number,
  ) {
    super(`API request failed (${kind}, status ${status})`);
    this.name = "ApiError";
  }
}

/** Fired when a request that expected a session gets a 401 (session expired or revoked). */
export const UNAUTHORIZED_EVENT = "admin:unauthorized";

const TIMEOUT_MS = 15_000;

function kindFromStatus(status: number): ApiErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 429) return "rate_limited";
  if (status >= 400 && status < 500) return "validation";
  return "server";
}

interface ApiRequest {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** Handle 401 locally instead of signalling an expired session (login, session probe). */
  handleUnauthorized?: boolean;
}

/**
 * Single entry point to the backend. The session lives only in the HttpOnly
 * cookie set by the API: it is sent with `credentials: "include"` and is never
 * read, stored or logged here.
 */
export async function apiFetch<T>(path: string, { method = "GET", body, handleUnauthorized = false }: ApiRequest = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${adminConfig.apiUrl}${path}`, {
      method,
      credentials: "include",
      cache: "no-store",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ApiError("network", 0);
  }

  if (!res.ok) {
    const kind = kindFromStatus(res.status);
    if (kind === "unauthorized" && !handleUnauthorized && typeof window !== "undefined") {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    throw new ApiError(kind, res.status);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
