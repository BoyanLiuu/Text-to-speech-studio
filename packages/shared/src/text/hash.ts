/**
 * SHA-256 over canonical UTF-8.
 *
 * The snapshot hash is the identity of a piece of text. Two things depend on it
 * being computed over *exactly* the canonical bytes:
 *
 *  - **Cache hits.** Same owner, same document, same snapshot hash and same
 *    voice configuration means the existing recording is reused and nothing is
 *    synthesized — which is the difference between $0 and a paid Polly call.
 *  - **Binding audio to text.** Speech marks index the canonical UTF-8, so a
 *    recording is only valid for the exact bytes that produced it.
 *
 * The server recalculates this before persistence and before generation
 * (FEATURE_ARCHITECTURE.md §2) rather than trusting a client-supplied value. It
 * lives in `shared` because both sides compute it and they must agree.
 */

/**
 * The narrow slice of WebCrypto this module needs, declared rather than pulled
 * in via `lib: ["DOM"]`.
 *
 * `crypto.subtle` and `TextEncoder` are host globals in every modern browser,
 * and in Node from **19** — Node 18 had `crypto` only behind
 * `--experimental-global-webcrypto`. This project pins `engines.node` to `24.x`
 * so that is moot, but the note has to be right: `declare const` shadows the
 * real global, so TypeScript cannot catch a host that lacks the binding and
 * this comment is the only thing standing in for that check.
 *
 * Adding `DOM` to this package's `lib` would type them
 * — along with `document`, `window` and every other browser API, in a package
 * whose whole purpose is to be safe for both sides to import. Declaring the two
 * things actually used states the dependency precisely instead.
 */
declare const crypto: {
  subtle: {
    digest(algorithm: "SHA-256", data: ArrayBufferView): Promise<ArrayBuffer>;
  };
};
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

const HEX = "0123456789abcdef";

const toHex = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let hex = "";
  for (const byte of bytes) {
    hex += HEX[byte >> 4];
    hex += HEX[byte & 0x0f];
  }
  return hex;
};

/**
 * Lowercase hex SHA-256 of the UTF-8 encoding of `canonicalText`.
 *
 * **Pass canonical text only.** Hashing raw input would make the hash depend on
 * line endings and Unicode composition, so the same document pasted from two
 * sources would miss its own cache and pay for synthesis twice. The parameter
 * is named to say so; `normalizeText` is what produces a valid argument.
 */
export const hashCanonicalText = async (
  canonicalText: string,
): Promise<string> => {
  const encoded = new TextEncoder().encode(canonicalText);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return toHex(digest);
};
