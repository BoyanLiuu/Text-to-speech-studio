import { apiErrorSchema, type ApiError } from "@readalong/shared/contracts";
import {
  MOCK_IDENTITY_HEADER,
  type ApiErrorCode,
} from "@readalong/shared/domain";
import type { z } from "zod";
import { MOCK_IDENTITIES, isMockIdentityKey } from "@/mocks/identities";
import { MOCK_API_ENABLED } from "@/mocks/enabled";
import { activeIdentityKey } from "@/mocks/session";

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

/**
 * The mock identity, sent only when the mock API is NOT answering.
 *
 * With MSW running, the service worker intercepts every `/api/v1` call and
 * reads the active identity from local storage itself, so the header is
 * redundant. Without it — `pnpm dev:real` — the request reaches a route handler
 * that has no other way to know who is calling until Clerk arrives at M09.
 *
 * Sending it grants nothing on its own: the server honours it only when its own
 * `MOCK_IDENTITY` flag is set, and that flag is server-side and absent by
 * default. The header name comes from `packages/shared` rather than being
 * written out here, because a literal on each side is one rename away from
 * every request silently becoming a 401.
 */
const mockIdentityHeader = (): Record<string, string> => {
  if (MOCK_API_ENABLED) return {};
  const key = activeIdentityKey();
  if (key === null || !isMockIdentityKey(key)) return {};
  return { [MOCK_IDENTITY_HEADER]: MOCK_IDENTITIES[key].userId };
};

/**
 * What every request to `/api/v1` carries, in one place.
 *
 * Spread by all four builders, and that is the point rather than tidiness: the
 * identity header was added to `apiGet` alone and silently missing from the
 * other three, so against the real API the browser could read everything and
 * write nothing. Saving a document answered "No active session" while the
 * library it would have joined was on screen, loaded, from the same account.
 *
 * Nothing caught it. The mock answers from a service worker that reads the
 * session out of local storage and never looks at a header; the route checks
 * call handlers as functions and build headers by hand. Only the real app in a
 * real browser goes through here, and until M06 nothing had.
 *
 * A single helper does not make the next omission impossible, but it makes it
 * one line in one file instead of four copies that have to agree.
 */
const baseHeaders = (): Record<string, string> => ({
  accept: "application/json",
  ...mockIdentityHeader(),
});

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
    headers: baseHeaders(),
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
 *
 * It sends the identity header for the same reason every other request does,
 * and the omission was the most expensive one possible: its only caller asks
 * *who am I*, so without the header the app asked that question anonymously,
 * was correctly told "nobody", and showed "Sign in to continue" against a
 * backend holding a perfectly good session. Every other request carried the
 * header and would have worked; the one that decides whether you are signed in
 * could not.
 *
 * Invisible to every test: the mock answers from a service worker that reads the
 * session out of local storage directly, and the route checks are called as
 * functions with headers built by hand. Only the real app, in a real browser,
 * goes through this function to that route.
 */
export const apiGetNullable = async <T extends z.ZodType>(
  path: string,
  schema: T,
  init?: { signal?: AbortSignal },
): Promise<z.infer<T> | null> => {
  const response = await fetch(path, {
    method: "GET",
    headers: baseHeaders(),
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
 * The shared body of every mutating request.
 *
 * `apiPost`, `apiPatch` and `apiDelete` differ only in verb and whether they
 * carry a payload; the parsing, the error envelope and the contract check are
 * identical, and three copies of that would be three places for it to drift.
 */
const sendJson = async <T extends z.ZodType>(
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body: unknown,
  schema: T,
  init?: { signal?: AbortSignal; idempotencyKey?: string },
): Promise<z.infer<T>> => {
  const response = await fetch(path, {
    method,
    headers: {
      ...baseHeaders(),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(init?.idempotencyKey === undefined
        ? {}
        : { "idempotency-key": init.idempotencyKey }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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
 * A mutation. Separate from `apiGet`, which caches differently and whose
 * failures the UI retries rather than explains.
 */
export const apiPost = async <T extends z.ZodType>(
  path: string,
  body: unknown,
  schema: T,
  init?: { signal?: AbortSignal; idempotencyKey?: string },
): Promise<z.infer<T>> => sendJson("POST", path, body, schema, init);

/** A partial update. Same contract discipline as `apiPost`. */
export const apiPatch = async <T extends z.ZodType>(
  path: string,
  body: unknown,
  schema: T,
): Promise<z.infer<T>> => sendJson("PATCH", path, body, schema);

/**
 * A deletion.
 *
 * Carries no body: everything these endpoints need is in the path and the query
 * string, and a DELETE with a payload is a shape some proxies drop.
 */
export const apiDelete = async <T extends z.ZodType>(
  path: string,
  schema: T,
): Promise<z.infer<T>> => sendJson("DELETE", path, undefined, schema);
