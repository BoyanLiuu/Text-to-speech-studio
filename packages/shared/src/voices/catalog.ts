/**
 * The Polly Standard voice catalog.
 *
 * **These are not invented numbers, and they are not verified either.** The
 * names, languages and genders are transcribed from the AWS Polly
 * documentation; what has not been checked is whether every one of them is
 * still offered on the Standard engine in the region this deploys to. Polly
 * retires voices and moves some to Neural-only, and Neural costs more per
 * character — which is the whole reason D035 picked Standard.
 *
 * So the catalog is a fixture until M10 validates it against `DescribeVoices`,
 * and `needsProviderVerification` below says so in the one place a reader will
 * look. Shipping a voice the provider no longer has would fail at synthesis
 * time, after the reservation, which is the most expensive place to find out.
 *
 * Neural-only voices are deliberately absent rather than listed and disabled:
 * a catalog that offers something it cannot deliver is worse than a smaller
 * one.
 */

export type Voice = {
  /** Polly's voice id, used verbatim in the synthesis request. */
  id: string;
  /** Display name. Identical to the id for Polly, kept separate for other providers. */
  name: string;
  /** BCP-47. A document matches a voice when its language matches this. */
  languageCode: string;
  /** Human-readable language, so the UI needs no locale table. */
  languageName: string;
  gender: "female" | "male";
  /**
   * Additional languages this voice reads acceptably. Polly marks a few voices
   * bilingual; `Aditi` reads Hindi and Indian English.
   */
  alsoReads?: readonly string[];
};

export const VOICES: readonly Voice[] = [
  // English
  {
    id: "Joanna",
    name: "Joanna",
    languageCode: "en-US",
    languageName: "English (US)",
    gender: "female",
  },
  {
    id: "Matthew",
    name: "Matthew",
    languageCode: "en-US",
    languageName: "English (US)",
    gender: "male",
  },
  {
    id: "Ivy",
    name: "Ivy",
    languageCode: "en-US",
    languageName: "English (US)",
    gender: "female",
  },
  {
    id: "Kendra",
    name: "Kendra",
    languageCode: "en-US",
    languageName: "English (US)",
    gender: "female",
  },
  {
    id: "Kimberly",
    name: "Kimberly",
    languageCode: "en-US",
    languageName: "English (US)",
    gender: "female",
  },
  {
    id: "Salli",
    name: "Salli",
    languageCode: "en-US",
    languageName: "English (US)",
    gender: "female",
  },
  {
    id: "Joey",
    name: "Joey",
    languageCode: "en-US",
    languageName: "English (US)",
    gender: "male",
  },
  {
    id: "Justin",
    name: "Justin",
    languageCode: "en-US",
    languageName: "English (US)",
    gender: "male",
  },
  {
    id: "Amy",
    name: "Amy",
    languageCode: "en-GB",
    languageName: "English (UK)",
    gender: "female",
  },
  {
    id: "Emma",
    name: "Emma",
    languageCode: "en-GB",
    languageName: "English (UK)",
    gender: "female",
  },
  {
    id: "Brian",
    name: "Brian",
    languageCode: "en-GB",
    languageName: "English (UK)",
    gender: "male",
  },
  {
    id: "Nicole",
    name: "Nicole",
    languageCode: "en-AU",
    languageName: "English (Australia)",
    gender: "female",
  },
  {
    id: "Russell",
    name: "Russell",
    languageCode: "en-AU",
    languageName: "English (Australia)",
    gender: "male",
  },
  {
    id: "Aditi",
    name: "Aditi",
    languageCode: "hi-IN",
    languageName: "Hindi",
    gender: "female",
    alsoReads: ["en-IN"],
  },
  {
    id: "Raveena",
    name: "Raveena",
    languageCode: "en-IN",
    languageName: "English (India)",
    gender: "female",
  },

  // Spanish
  {
    id: "Conchita",
    name: "Conchita",
    languageCode: "es-ES",
    languageName: "Spanish (Spain)",
    gender: "female",
  },
  {
    id: "Lucia",
    name: "Lucia",
    languageCode: "es-ES",
    languageName: "Spanish (Spain)",
    gender: "female",
  },
  {
    id: "Enrique",
    name: "Enrique",
    languageCode: "es-ES",
    languageName: "Spanish (Spain)",
    gender: "male",
  },
  {
    id: "Mia",
    name: "Mia",
    languageCode: "es-MX",
    languageName: "Spanish (Mexico)",
    gender: "female",
  },

  // French
  {
    id: "Celine",
    name: "Céline",
    languageCode: "fr-FR",
    languageName: "French",
    gender: "female",
  },
  {
    id: "Lea",
    name: "Léa",
    languageCode: "fr-FR",
    languageName: "French",
    gender: "female",
  },
  {
    id: "Mathieu",
    name: "Mathieu",
    languageCode: "fr-FR",
    languageName: "French",
    gender: "male",
  },

  // German
  {
    id: "Marlene",
    name: "Marlene",
    languageCode: "de-DE",
    languageName: "German",
    gender: "female",
  },
  {
    id: "Vicki",
    name: "Vicki",
    languageCode: "de-DE",
    languageName: "German",
    gender: "female",
  },
  {
    id: "Hans",
    name: "Hans",
    languageCode: "de-DE",
    languageName: "German",
    gender: "male",
  },

  // Italian
  {
    id: "Carla",
    name: "Carla",
    languageCode: "it-IT",
    languageName: "Italian",
    gender: "female",
  },
  {
    id: "Bianca",
    name: "Bianca",
    languageCode: "it-IT",
    languageName: "Italian",
    gender: "female",
  },
  {
    id: "Giorgio",
    name: "Giorgio",
    languageCode: "it-IT",
    languageName: "Italian",
    gender: "male",
  },

  // Portuguese
  {
    id: "Ines",
    name: "Inês",
    languageCode: "pt-PT",
    languageName: "Portuguese (Portugal)",
    gender: "female",
  },
  {
    id: "Cristiano",
    name: "Cristiano",
    languageCode: "pt-PT",
    languageName: "Portuguese (Portugal)",
    gender: "male",
  },
  {
    id: "Vitoria",
    name: "Vitória",
    languageCode: "pt-BR",
    languageName: "Portuguese (Brazil)",
    gender: "female",
  },
  {
    id: "Ricardo",
    name: "Ricardo",
    languageCode: "pt-BR",
    languageName: "Portuguese (Brazil)",
    gender: "male",
  },

  // East Asian
  {
    id: "Mizuki",
    name: "Mizuki",
    languageCode: "ja-JP",
    languageName: "Japanese",
    gender: "female",
  },
  {
    id: "Takumi",
    name: "Takumi",
    languageCode: "ja-JP",
    languageName: "Japanese",
    gender: "male",
  },
  {
    id: "Zhiyu",
    name: "Zhiyu",
    languageCode: "zh-CN",
    languageName: "Chinese (Mandarin)",
    gender: "female",
  },
  {
    id: "Seoyeon",
    name: "Seoyeon",
    languageCode: "ko-KR",
    languageName: "Korean",
    gender: "female",
  },

  // Other European
  {
    id: "Tatyana",
    name: "Tatyana",
    languageCode: "ru-RU",
    languageName: "Russian",
    gender: "female",
  },
  {
    id: "Maxim",
    name: "Maxim",
    languageCode: "ru-RU",
    languageName: "Russian",
    gender: "male",
  },
  {
    id: "Lotte",
    name: "Lotte",
    languageCode: "nl-NL",
    languageName: "Dutch",
    gender: "female",
  },
  {
    id: "Ruben",
    name: "Ruben",
    languageCode: "nl-NL",
    languageName: "Dutch",
    gender: "male",
  },
  {
    id: "Ewa",
    name: "Ewa",
    languageCode: "pl-PL",
    languageName: "Polish",
    gender: "female",
  },
  {
    id: "Jacek",
    name: "Jacek",
    languageCode: "pl-PL",
    languageName: "Polish",
    gender: "male",
  },
  {
    id: "Astrid",
    name: "Astrid",
    languageCode: "sv-SE",
    languageName: "Swedish",
    gender: "female",
  },
  {
    id: "Naja",
    name: "Naja",
    languageCode: "da-DK",
    languageName: "Danish",
    gender: "female",
  },
  {
    id: "Mads",
    name: "Mads",
    languageCode: "da-DK",
    languageName: "Danish",
    gender: "male",
  },
  {
    id: "Liv",
    name: "Liv",
    languageCode: "nb-NO",
    languageName: "Norwegian",
    gender: "female",
  },
  {
    id: "Carmen",
    name: "Carmen",
    languageCode: "ro-RO",
    languageName: "Romanian",
    gender: "female",
  },
  {
    id: "Filiz",
    name: "Filiz",
    languageCode: "tr-TR",
    languageName: "Turkish",
    gender: "female",
  },
  {
    id: "Dora",
    name: "Dóra",
    languageCode: "is-IS",
    languageName: "Icelandic",
    gender: "female",
  },
  {
    id: "Karl",
    name: "Karl",
    languageCode: "is-IS",
    languageName: "Icelandic",
    gender: "male",
  },
  {
    id: "Gwyneth",
    name: "Gwyneth",
    languageCode: "cy-GB",
    languageName: "Welsh",
    gender: "female",
  },
  {
    id: "Zeina",
    name: "Zeina",
    languageCode: "arb",
    languageName: "Arabic",
    gender: "female",
  },
];

/**
 * True for the whole catalog in phase 1.
 *
 * Read by the UI so the uncertainty is visible to the person choosing, not only
 * to whoever reads this file. M10 replaces the catalog with `DescribeVoices`
 * output and this becomes false.
 */
export const needsProviderVerification = true;

/** Every language the catalog can read, including bilingual secondaries. */
export const catalogLanguages = (): { code: string; name: string }[] => {
  const seen = new Map<string, string>();
  for (const voice of VOICES) {
    seen.set(voice.languageCode, voice.languageName);
    for (const extra of voice.alsoReads ?? []) {
      if (!seen.has(extra)) seen.set(extra, extra);
    }
  }
  return [...seen.entries()]
    .map(([code, name]) => ({ code, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
};

/**
 * Whether a voice can read a language.
 *
 * Exact match on the full tag, plus the bilingual secondaries. Deliberately
 * **not** a prefix match: `es-ES` and `es-MX` are different enough that reading
 * Mexican Spanish in a Castilian voice is a visible mistake, and `en-US` versus
 * `en-GB` changes pronunciation throughout. A reader who wants the other accent
 * can pick it; one who does not should not be given it silently.
 */
export const voiceReads = (voice: Voice, languageCode: string): boolean =>
  voice.languageCode === languageCode ||
  (voice.alsoReads?.includes(languageCode) ?? false);

/**
 * Voices for a language, or the whole catalog when no language is known.
 *
 * A new document has no language until one is chosen, so an empty filter must
 * mean "everything" rather than "nothing" — the opposite would leave a fresh
 * editor with no voices at all and nothing explaining why.
 */
export const voicesFor = (languageCode?: string): readonly Voice[] =>
  languageCode === undefined || languageCode.length === 0
    ? VOICES
    : VOICES.filter((voice) => voiceReads(voice, languageCode));

export const findVoice = (id: string): Voice | undefined =>
  VOICES.find((voice) => voice.id === id);
