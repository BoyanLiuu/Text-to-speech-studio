import type { DocumentSummary } from "@readalong/shared/contracts";

/**
 * Bulk library fixtures, generated from a fixed table.
 *
 * The hand-written fixtures in `fixtures.ts` exist to make specific *states*
 * reachable on first load — a partial recording, an outdated snapshot, an
 * unresolved job. These exist for a different reason: to make the library's
 * **behaviour** reviewable. Five documents cannot show a second page, a tie in
 * a sort, or a filter that narrows across pages.
 *
 * Deliberately deterministic — a fixed list rather than a seeded random
 * generator. A library whose contents reshuffle between reloads cannot be
 * reviewed by eye, and a pagination bug that only appears for some seeds is
 * worse than one that always appears.
 *
 * Two of these share `updatedAt` exactly (`doc_gen_12` and `doc_gen_13`). That
 * is the point: a sort without an id tie-break can return one of them on both
 * pages and the other on neither, and nothing else in the fixtures provokes it.
 */

type Spec = [
  /** Title. */
  string,
  /** Tags. */
  string[],
  /** Language codes across all versions, empty when never generated. */
  string[],
  /** Duration in seconds, or null for no recording. */
  number | null,
  /** `FULL` | `AUDIO_ONLY` | `MARKS_ONLY`, ignored when duration is null. */
  "FULL" | "AUDIO_ONLY" | "MARKS_ONLY",
  /** Snapshot compatibility. */
  "CURRENT" | "OUTDATED",
  /** Favourite. */
  boolean,
];

const SPECS: Spec[] = [
  [
    "A Room with a View, chapter 1",
    ["classics", "fiction"],
    ["en-GB"],
    1_840,
    "FULL",
    "CURRENT",
    false,
  ],
  [
    "Annual letter to shareholders",
    ["work"],
    ["en-US"],
    2_310,
    "FULL",
    "CURRENT",
    true,
  ],
  [
    "Apuntes de gramática",
    ["language-learning"],
    ["es-ES"],
    640,
    "FULL",
    "CURRENT",
    false,
  ],
  [
    "Bedtime stories, collected",
    ["fiction"],
    ["en-US"],
    3_120,
    "FULL",
    "CURRENT",
    true,
  ],
  [
    "Chapter notes — thermodynamics",
    ["study"],
    ["en-US"],
    980,
    "AUDIO_ONLY",
    "CURRENT",
    false,
  ],
  [
    "Conference talk transcript",
    ["work", "talks"],
    ["en-US"],
    2_640,
    "FULL",
    "OUTDATED",
    false,
  ],
  [
    "Correspondance de Flaubert",
    ["classics"],
    ["fr-FR"],
    1_520,
    "FULL",
    "CURRENT",
    false,
  ],
  ["Daily standup notes", ["work"], [], null, "FULL", "CURRENT", false],
  [
    "Der Prozess, Kapitel 1",
    ["classics", "fiction"],
    ["de-DE"],
    1_760,
    "FULL",
    "CURRENT",
    false,
  ],
  [
    "Essays in idleness",
    ["classics"],
    ["en-GB"],
    1_280,
    "MARKS_ONLY",
    "CURRENT",
    false,
  ],
  [
    "Field notes, Hokkaidō",
    ["travel"],
    ["ja-JP"],
    720,
    "FULL",
    "CURRENT",
    true,
  ],
  [
    "Grammar drills, set one",
    ["language-learning", "study"],
    ["es-ES"],
    410,
    "FULL",
    "CURRENT",
    false,
  ],
  [
    "Grammar drills, set two",
    ["language-learning", "study"],
    ["es-ES"],
    430,
    "FULL",
    "CURRENT",
    false,
  ],
  ["How to read a paper", ["study"], ["en-US"], 890, "FULL", "CURRENT", true],
  [
    "Interview prep, systems",
    ["work", "study"],
    ["en-US"],
    1_640,
    "FULL",
    "OUTDATED",
    false,
  ],
  [
    "Il Gattopardo, prologo",
    ["classics", "fiction"],
    ["it-IT"],
    1_410,
    "FULL",
    "CURRENT",
    false,
  ],
  ["Journal, March", ["personal"], ["en-GB"], 520, "FULL", "CURRENT", false],
  [
    "Kitchen notes and timings",
    ["personal"],
    [],
    null,
    "FULL",
    "CURRENT",
    false,
  ],
  [
    "Letters from a Stoic, I–V",
    ["classics", "philosophy"],
    ["en-US"],
    2_050,
    "FULL",
    "CURRENT",
    true,
  ],
  [
    "Lecture: distributed systems",
    ["study", "talks"],
    ["en-US"],
    3_480,
    "AUDIO_ONLY",
    "CURRENT",
    false,
  ],
  [
    "Noticias del mes pasado",
    ["language-learning"],
    ["es-ES"],
    560,
    "FULL",
    "CURRENT",
    true,
  ],
  [
    "On the shortness of life",
    ["classics", "philosophy"],
    ["en-GB"],
    1_920,
    "FULL",
    "CURRENT",
    false,
  ],
  ["Onboarding runbook", ["work"], ["en-US"], 1_140, "FULL", "OUTDATED", false],
  [
    "Poems for the morning",
    ["poetry"],
    ["en-US"],
    380,
    "FULL",
    "CURRENT",
    true,
  ],
  ["Project retrospective", ["work"], ["en-US"], 760, "FULL", "CURRENT", false],
  ["Reading list, this year", ["personal"], [], null, "FULL", "CURRENT", false],
  [
    "Recipes to try",
    ["personal"],
    ["en-GB"],
    290,
    "MARKS_ONLY",
    "CURRENT",
    false,
  ],
  [
    "Résumé des chapitres",
    ["language-learning"],
    ["fr-FR"],
    680,
    "FULL",
    "CURRENT",
    false,
  ],
  [
    "Short fiction, three pieces",
    ["fiction"],
    ["en-US"],
    1_680,
    "FULL",
    "CURRENT",
    false,
  ],
  [
    "Speech draft, final",
    ["work", "talks"],
    ["en-GB"],
    940,
    "FULL",
    "CURRENT",
    true,
  ],
  ["Study plan, autumn", ["study"], [], null, "FULL", "CURRENT", false],
  [
    "The Analects, book II",
    ["classics", "philosophy"],
    ["zh-CN"],
    1_240,
    "FULL",
    "CURRENT",
    false,
  ],
  [
    "The Waste Land",
    ["poetry", "classics"],
    ["en-GB"],
    820,
    "FULL",
    "CURRENT",
    true,
  ],
  [
    "Travel diary, Lisbon",
    ["travel", "personal"],
    ["pt-PT"],
    1_060,
    "FULL",
    "CURRENT",
    false,
  ],
  ["Weekly review template", ["work"], [], null, "FULL", "CURRENT", false],
  [
    "Zen and the art of debugging",
    ["study", "philosophy"],
    ["en-US"],
    1_520,
    "FULL",
    "OUTDATED",
    false,
  ],
];

/**
 * Timestamps run backwards from a fixed date at one-day steps, so "sort by
 * updated" has a meaningful order and "sort by created" a different one.
 *
 * Index 12 and 13 deliberately share the same `updatedAt`, which is the tie the
 * stable-sort tests rely on.
 */
const BASE = Date.UTC(2026, 11, 14, 9, 0, 0);
const DAY = 86_400_000;

const isoAt = (daysAgo: number): string =>
  new Date(BASE - daysAgo * DAY).toISOString();

export const GENERATED_DOCUMENTS: DocumentSummary[] = SPECS.map(
  (
    [
      title,
      tags,
      languageCodes,
      durationSeconds,
      capability,
      compatibility,
      favorite,
    ],
    index,
  ): DocumentSummary => {
    const id = `doc_gen_${index.toString().padStart(2, "0")}`;
    const updatedDaysAgo = index === 13 ? 12 : index;

    return {
      id,
      title,
      // Roughly 11 characters per second of speech. A fixture, not a measurement.
      codePointCount:
        durationSeconds === null ? 280 + index * 37 : durationSeconds * 11,
      languageCodes,
      tags,
      favorite,
      audioVersionCount: durationSeconds === null ? 0 : 1,
      latestVersion:
        durationSeconds === null
          ? null
          : {
              id: `ver_gen_${index.toString().padStart(2, "0")}`,
              capability,
              compatibility,
              voiceId: languageCodes[0]?.startsWith("es")
                ? "Lucia"
                : languageCodes[0]?.startsWith("fr")
                  ? "Lea"
                  : languageCodes[0]?.startsWith("ja")
                    ? "Takumi"
                    : "Joanna",
              durationMs: durationSeconds * 1000,
            },
      createdAt: isoAt(index + 40),
      updatedAt: isoAt(updatedDaysAgo),
    };
  },
);
