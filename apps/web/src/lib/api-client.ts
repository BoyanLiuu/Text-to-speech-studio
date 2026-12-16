import { apiErrorSchema, type ApiError } from "@readalong/shared/contracts";
import type { ApiErrorCode } from "@readalong/shared/domain";
import type { z } from "zod";

/**
 * The only way the browser talks to `/api/v1`. Every response is parsed through
 * the caller's schema rather than cast, because a cast asserts a shape nothing
 * verified — and in phase 1 the "server" is a mock whose drift is exactly what
 * this layer exists to catch.
 */

/**
 * A failed request, carrying the server's own error envelope. `code` is what
 * the UI branches on; `retryable` is the server's judgement and is never
 * inferred from the status.
 */
export class ApiRequestError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly requestId: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(status: number, body: ApiError) {
    super(body.error.message);
    this.name = "ApiRequestError";
    this.code = body.error.code;
    this.status = status;
    this.requestId = body.error.requestId;
    this.retryable = body.error.retryable;
    this.details = body.error.details;
  }
}

/** The response was not JSON, or did not match the contract. */
export class ApiContractError extends Error {
  constructor(
    readonly path: string,
    readonly cause: unknown,
  ) {
    super(`Response from ${path} did not match its contract`);
    this.name = "ApiContractError";
  }
}

const parseErrorBody = (status: number, payload: unknown): never => {
  const parsed = apiErrorSchema.safeParse(payload);
  if (parsed.success) throw new ApiRequestError(status, parsed.data);
  // A non-2xx that is not even shaped like our error envelope. Most likely the
  // Next server answering a route the mock API never claimed.
  throw new ApiContractError("error envelope", payload);
};

export const apiGet = async <T extends z.ZodType>(
  path: string,
  schema: T,
  init?: { signal?: AbortSignal },
): Promise<z.infer<T>> => {
  const response = await fetch(path, {
    method: "GET",
    headers: { accept: "application/json" },
    // Private responses are never stored. ARCHITECTURE.md §8.
    cache: "no-store",
    signal: init?.signal,
  });

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (cause) {
    throw new ApiContractError(path, cause);
  }

  if (!response.ok) parseErrorBody(response.status, payload);

  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new ApiContractError(path, parsed.error);
  return parsed.data;
};

/**
 * A request whose 200 body may be `null` — currently only `/api/v1/session`,
 * where "nobody is signed in" is a successful answer rather than a 401.
 */
export const apiGetNullable = async <T extends z.ZodType>(
  path: string,
  schema: T,
  init?: { signal?: AbortSignal },
): Promise<z.infer<T> | null> => {
  const response = await fetch(path, {
    method: "GET",
    headers: { accept: "application/json" },
    cache: "no-store",
    signal: init?.signal,
  });

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (cause) {
    throw new ApiContractError(path, cause);
  }

  if (!response.ok) parseErrorBody(response.status, payload);
  if (payload === null) return null;

  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new ApiContractError(path, parsed.error);
  return parsed.data;
};

/**
 * A mutation. Separate from `apiGet` rather than a shared helper with a method
 * parameter, because the two differ in more than the verb: this sends a body,
 * never caches, and its failures are the ones the UI has to explain in detail
 * rather than retry.
 */
export const apiPost = async <T extends z.ZodType>(
  path: string,
  body: unknown,
  schema: T,
  init?: { signal?: AbortSignal; idempotencyKey?: string },
): Promise<z.infer<T>> => {
  const response = await fetch(path, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      // Generation will require this (ARCHITECTURE.md §8); creating a document
      // does not, so it is sent only when a caller supplies one.
      ...(init?.idempotencyKey === undefined
        ? {}
        : { "idempotency-key": init.idempotencyKey }),
    },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: init?.signal,
  });

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (cause) {
    throw new ApiContractError(path, cause);
  }

  if (!response.ok) parseErrorBody(response.status, payload);

  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new ApiContractError(path, parsed.error);
  return parsed.data;
};
