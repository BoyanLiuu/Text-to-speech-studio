import { describe, expect, it } from "vitest";
import {
  VOICES,
  catalogLanguages,
  findVoice,
  voiceReads,
  voicesFor,
} from "./catalog.ts";

describe("catalog integrity", () => {
  it("has no duplicate voice ids", () => {
    // The id goes into the synthesis request verbatim, and a duplicate would
    // make `findVoice` return whichever came first — so a user could select one
    // voice and be billed for another.
    const ids = VOICES.map((voice) => voice.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives every voice a language tag with a region or a bare code", () => {
    // Polly's tags are BCP-47 except `arb`, which is the ISO 639-3 code for
    // Modern Standard Arabic and genuinely has no region. Asserted so that a
    // typo like `en_US` or `eng` is caught rather than quietly matching nothing.
    VOICES.forEach((voice) => {
      expect(
        /^[a-z]{2}-[A-Z]{2}$|^arb$/.test(voice.languageCode),
        `${voice.id} has language code "${voice.languageCode}"`,
      ).toBe(true);
    });
  });

  it("gives every voice a human-readable language name", () => {
    // The UI builds its language list from these rather than carrying a locale
    // table, so a blank one would render an unlabelled option.
    VOICES.forEach((voice) => {
      expect(voice.languageName.length, `${voice.id}`).toBeGreaterThan(0);
    });
  });
});

describe("matching a document's language", () => {
  it("does not match across regions", () => {
    // Deliberate: reading Mexican Spanish in a Castilian voice is a visible
    // mistake, and `en-US` against `en-GB` changes pronunciation throughout. A
    // reader who wants the other accent can choose it; one who does not should
    // not be handed it silently.
    const lucia = findVoice("Lucia");
    expect(lucia).toBeDefined();
    if (lucia === undefined) return;

    expect(voiceReads(lucia, "es-ES")).toBe(true);
    expect(voiceReads(lucia, "es-MX")).toBe(false);
    expect(voiceReads(lucia, "es")).toBe(false);
  });

  it("honours a bilingual voice's second language", () => {
    const aditi = findVoice("Aditi");
    expect(aditi).toBeDefined();
    if (aditi === undefined) return;

    expect(voiceReads(aditi, "hi-IN")).toBe(true);
    expect(voiceReads(aditi, "en-IN")).toBe(true);
    expect(voiceReads(aditi, "en-US")).toBe(false);
  });
});

describe("filtering", () => {
  it("returns the whole catalog when no language is known", () => {
    // A new document has no language yet. An empty filter meaning "nothing"
    // would leave a fresh editor with no voices and nothing explaining why.
    expect(voicesFor()).toHaveLength(VOICES.length);
    expect(voicesFor("")).toHaveLength(VOICES.length);
  });

  it("returns nothing for a language no voice reads", () => {
    // The "filter no results" state, and not hypothetical: a document can be in
    // a language Polly Standard does not offer at all.
    expect(voicesFor("xx-XX")).toEqual([]);
  });

  it("includes bilingual voices in their second language's list", () => {
    const ids = voicesFor("en-IN").map((voice) => voice.id);
    expect(ids).toContain("Raveena");
    expect(ids).toContain("Aditi");
  });
});

describe("language list", () => {
  it("includes every language some voice reads, bilingual ones included", () => {
    const codes = catalogLanguages().map((entry) => entry.code);
    expect(codes).toContain("en-IN");
    // Every voice's primary language is offered, or a document in it could
    // never be matched.
    VOICES.forEach((voice) => {
      expect(codes, `${voice.id}`).toContain(voice.languageCode);
    });
  });

  it("lists each language once", () => {
    const codes = catalogLanguages().map((entry) => entry.code);
    expect(new Set(codes).size).toBe(codes.length);
  });
});
