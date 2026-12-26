import { describe, expect, it } from "vitest";
import { hashCanonicalText } from "./hash.ts";
import { normalizeText } from "./normalize.ts";

describe("hashCanonicalText", () => {
  it("matches the known SHA-256 of a known string", () => {
    // Pinned against an external value rather than against itself. A
    // self-referential snapshot test would pass just as happily if the
    // algorithm were swapped for something else entirely — and this hash is
    // what decides whether a paid synthesis call is skipped.
    return expect(hashCanonicalText("abc")).resolves.toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("hashes the empty string to the known digest", () =>
    expect(hashCanonicalText("")).resolves.toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    ));

  it("encodes as UTF-8, not UTF-16", async () => {
    // The bug: hashing UTF-16 code units. Every non-ASCII document would then
    // hash differently from the bytes Polly was actually sent, so the mark
    // offsets would index text the hash does not describe.
    //
    // Pinned against the digest of the three UTF-8 bytes E6 97 A5. The UTF-16LE
    // digest of the same character is
    // 0d6182a8543772071556e73a308cdc334b08f6cd1d6686b9cb7e336b3883ddde, so this
    // assertion fails if the encoding changes — recorded as a comment rather
    // than a second `expect`, because comparing two hardcoded literals to each
    // other exercises no code at all.
    await expect(hashCanonicalText("日")).resolves.toBe(
      "85217f7aff77841438439fb3e7cf37bb3062fb026453c7692247d3a5641a0115",
    );
  });

  it("gives visually identical NFC and NFD text the same hash", async () => {
    // The whole point of normalizing before hashing. `café` typed on macOS
    // (NFD) and on Windows (NFC) look the same and must be one document — if
    // they hashed differently the author would pay to synthesize the same text
    // twice and get two recordings they cannot tell apart.
    //
    // The decomposed side is written as explicit escapes. Typed as a literal it
    // is indistinguishable from the composed one on screen, and an editor
    // normalizing this file on save silently turns both sides into U+00E9 —
    // at which point the test asserts `x === x` and passes with the NFC step
    // deleted from `normalizeText` entirely. It did exactly that until review
    // dumped the code points.
    const COMPOSED = "caf\u00E9"; // é as one code point
    const DECOMPOSED = "cafe\u0301"; // e + combining acute
    expect(COMPOSED).not.toBe(DECOMPOSED);

    const composed = normalizeText(COMPOSED);
    const decomposed = normalizeText(DECOMPOSED);
    if (!composed.ok || !decomposed.ok) {
      throw new Error("fixtures must normalize");
    }

    expect(decomposed.text).toBe(composed.text);
    await expect(hashCanonicalText(decomposed.text)).resolves.toBe(
      await hashCanonicalText(composed.text),
    );
  });

  it("gives different text different hashes", async () => {
    // Guards the opposite failure: a cache hit on text that was never
    // synthesized would serve audio belonging to a different document.
    const one = await hashCanonicalText("the first paragraph");
    const two = await hashCanonicalText("the first paragraph.");
    expect(one).not.toBe(two);
  });

  it("returns lowercase hex of exactly 64 characters", async () => {
    // The column width a snapshot hash is stored in, and the form every
    // comparison assumes. A mixed-case digest would compare unequal to itself.
    const digest = await hashCanonicalText("anything");
    expect(digest).toMatch(/^[0-9a-f]{64}$/u);
  });
});
