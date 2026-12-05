import { learnerHeaders } from "@/lib/school";

type ApiError = {
  code?: string;
  message?: string;
  details?: Record<string, unknown>;
};

/**
 * A failed API response. Its `message` is the API's English text, for logs;
 * show learners `learnerErrorMessage(t, error)` instead, which uses `code` and
 * `reason`.
 */
export class RequestError extends Error {
  readonly code?: string;
  readonly reason?: string;

  constructor(
    message: string,
    readonly status: number,
    details: { code?: string; reason?: string } = {},
  ) {
    super(message);
    this.name = "RequestError";
    this.code = details.code;
    this.reason = details.reason;
  }
}

/** A `RequestError` from a failed response's JSON body (or its absence). */
export function requestErrorFrom(status: number, body: unknown): RequestError {
  const error = (body && typeof body === "object" ? body : {}) as ApiError;
  const reason = error.details?.reason;
  return new RequestError(error.message ?? "The request could not be completed.", status, {
    code: typeof error.code === "string" ? error.code : undefined,
    reason: typeof reason === "string" ? reason : undefined,
  });
}

export async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = learnerHeaders(init.headers);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(path, {
    ...init,
    cache: "no-store",
    credentials: "include",
    headers,
  });
  const body = (await response.json().catch(() => null)) as T & ApiError;
  if (!response.ok) throw requestErrorFrom(response.status, body);
  return body as T;
}
