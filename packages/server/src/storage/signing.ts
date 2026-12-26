import { createHmac, timingSafeEqual } from "node:crypto";
import { DELIVERY } from "@readalong/shared/limits";
import { storageEnv } from "./env.ts";

/**
 * Signed asset URLs: the local stand-in for a presigned S3 GET.
 *
 * ### Why the header could not work
 *
 * The asset route authorized by `x-mock-identity`, and every test of it passed,
 * because the tests call the handler as a function and build that header by
 * hand. Then a real browser asked: `<audio src="…">` **cannot send a custom
 * header**, so the one consumer that matters got 401 and reported "this browser
 * cannot play this audio format". The same for the marks fetch.
 *
 * That is not a bug in the route so much as the wrong authorization model for
 * the thing being authorized, and §4 had already specified the right one: issue
 * a signed GET after checking ownership, valid for at most fifteen minutes.
 * ARCHITECTURE.md §1 goes further — at M09 the browser fetches S3 directly and
 * the web server is not in the path at all, which only works if the URL carries
 * its own authorization.
 *
 * ### The URL is a bearer credential
 *
 * §10 says so plainly: "URLs are reusable bearer credentials until expiry;
 * issuance limits are not bandwidth caps." Anyone holding this URL can read this
 * asset until it expires, and that is the accepted property of the design rather
 * than an oversight. The mitigations are the ones the document names: a short
 * window, ownership checked at issuance, and never logging the URL.
 *
 * ### What is signed, and what is not
 *
 * The asset and the expiry, and nothing else. The owner is deliberately NOT in
 * the signature: verification would then need to know which owner to check
 * against, and the only way to know that is a session — which is precisely what
 * a signed URL exists to do without. A first draft bound it and was circular.
 *
 * That matches what a presigned S3 URL actually is: a grant over one object for
 * one window, not a statement about a person. Ownership is established once, at
 * issuance, by a route that does check it.
 */

const encoder = new TextEncoder();

/** What is signed: the exact thing being granted, and for how long. */
const payload = (input: {
  audioVersionId: string;
  filename: string;
  expiresAt: number;
}): string => `${input.audioVersionId}/${input.filename}/${input.expiresAt}`;

const sign = (value: string): string =>
  createHmac("sha256", storageEnv.ASSET_URL_SECRET)
    .update(value)
    .digest("base64url");

/**
 * A URL for one asset, good for `DELIVERY.signedUrlMaxSeconds`.
 *
 * Relative, because the browser resolves it against the page it came from and
 * because an absolute URL would need a configured origin that does not exist
 * locally. At M09 this returns an S3 URL and the reader does not notice.
 */
export const signAssetUrl = (input: {
  audioVersionId: string;
  filename: string;
}): string => {
  const expiresAt =
    Math.floor(Date.now() / 1000) + DELIVERY.signedUrlMaxSeconds;
  const signature = sign(payload({ ...input, expiresAt }));

  return `/api/v1/audio-versions/${input.audioVersionId}/assets/${input.filename}?expires=${expiresAt}&signature=${signature}`;
};

export type SignatureVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "MISSING" | "EXPIRED" | "INVALID" };

/**
 * Check a presented signature, without consulting the session.
 *
 * No session check on purpose — that is the whole point of a signed URL, and
 * requiring one would reintroduce the failure this exists to fix. Ownership was
 * established when the URL was issued, by a route that did check.
 *
 * `timingSafeEqual` rather than `===`: comparing HMACs with early-exit equality
 * leaks their prefix through timing, which is how a forgery is built one byte at
 * a time. Lengths are compared first because `timingSafeEqual` throws on a
 * mismatch rather than returning false.
 */
export const verifyAssetUrl = (input: {
  audioVersionId: string;
  filename: string;
  expires: string | null;
  signature: string | null;
}): SignatureVerdict => {
  if (input.expires === null || input.signature === null) {
    return { ok: false, reason: "MISSING" };
  }

  const expiresAt = Number(input.expires);
  if (!Number.isInteger(expiresAt)) return { ok: false, reason: "INVALID" };

  // Expiry before signature, so an expired token is reported as expired rather
  // than as a forgery — the reader refreshes on the first, and gives up on the
  // second.
  if (expiresAt * 1000 <= Date.now()) return { ok: false, reason: "EXPIRED" };

  const expected = encoder.encode(
    sign(
      payload({
        audioVersionId: input.audioVersionId,
        filename: input.filename,
        expiresAt,
      }),
    ),
  );
  const presented = encoder.encode(input.signature);

  if (expected.length !== presented.length) {
    return { ok: false, reason: "INVALID" };
  }
  return timingSafeEqual(expected, presented)
    ? { ok: true }
    : { ok: false, reason: "INVALID" };
};
