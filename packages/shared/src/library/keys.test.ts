import { describe, expect, it } from "vitest";
import { searchKey, titleSortKey } from "./keys.ts";

/**
 * The keys are only worth storing if sorting by them agrees with the comparison
 * they replace. These tests are that agreement, stated as a differential check
 * against `localeCompare` itself rather than against hand-written expectations —
 * the point is not "this key looks right", it is "SQL ordering on this key and
 * the browser's `localeCompare` cannot disagree".
 */

const collator = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });

const sign = (value: number): -1 | 0 | 1 =>
  value < 0 ? -1 : value > 0 ? 1 : 0;

/**
 * `TextEncoder`, declared rather than imported, exactly as `text/hash.ts` does.
 *
 * `Buffer` would have been shorter and is a Node global, in a package whose
 * whole purpose is to be safe for the browser to import. The typecheck caught
 * it — `packages/shared` carries no Node types on purpose.
 */
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

const utf8 = new TextEncoder();

/**
 * What Postgres does: byte comparison of the stored key.
 *
 * UTF-8 bytes, not JavaScript `<`. The two differ — `<` compares UTF-16 code
 * units, which disagrees with UTF-8 byte order above the BMP — and the column
 * is `TEXT COLLATE "C"`, which is bytes. Comparing with `<` is how the first
 * version of this test passed while proving nothing: it was byte-ish order
 * checked against byte-ish order, while the column it stood in for was collated
 * `en_US.UTF-8`. That column ordered `"a-b"` and `"a_b"` opposite to this test,
 * and the test could not see it.
 */
const byKey = (a: string, b: string): number => {
  const left = utf8.encode(titleSortKey(a));
  const right = utf8.encode(titleSortKey(b));
  const shared = Math.min(left.length, right.length);
  for (let index = 0; index < shared; index += 1) {
    const a8 = left[index] as number;
    const b8 = right[index] as number;
    if (a8 !== b8) return a8 < b8 ? -1 : 1;
  }
  // A prefix sorts before the string that extends it, which is what both
  // `memcmp` and Postgres do once the shared bytes are equal.
  return Math.sign(left.length - right.length);
};

describe("searchKey", () => {
  it("folds case and accents so an unaccented query finds an accented title", () => {
    expect(searchKey("Café")).toBe(searchKey("cafe"));
    expect(searchKey("ÅNGSTRÖM")).toBe(searchKey("angstrom"));
  });

  it("leaves a key a substring search can use", () => {
    // The property the library's `q` filter depends on: a folded query is a
    // substring of a folded title exactly when the raw one should have matched.
    expect(searchKey("Le Café de Paris").includes(searchKey("cafe de"))).toBe(
      true,
    );
  });
});

describe("titleSortKey", () => {
  it("compares digit runs as numbers, not as text", () => {
    expect(byKey("Chapter 2", "Chapter 10")).toBe(-1);
    // The failure this prevents, and the reason the key exists: byte order puts
    // "10" before "2" because "1" < "2".
    expect("Chapter 10" < "Chapter 2").toBe(true);
  });

  it("sorts an accented title where a reader expects, not after Z", () => {
    expect(byKey("Ångström", "Zebra")).toBe(-1);
    expect("Ångström" < "Zebra").toBe(false);
  });

  it("agrees with localeCompare across a spread of real-shaped titles", () => {
    const titles = [
      "Chapter 1",
      "Chapter 2",
      "Chapter 10",
      "Chapter 100",
      "chapter 3",
      "Ångström",
      "Angstrom",
      "Zebra",
      "zebra",
      "Café",
      "cafe",
      "Part 2 of 10",
      "Part 2 of 2",
      "Release notes v1.9",
      "Release notes v1.10",
      "日本語",
      "",
      "   leading spaces",
      "9 lives",
      "10 lives",
    ];

    // Every ordered pair, both directions. A disagreement on any one of them is
    // a title that appears in a different place depending on which side sorted.
    const disagreements: string[] = [];
    for (const a of titles) {
      for (const b of titles) {
        const expected = sign(collator(a, b));
        const actual = sign(byKey(a, b));
        // Ties are allowed to differ in only one direction: the collator may
        // call two titles equal where the key separates them (it keeps more
        // information). The reverse — the key calling distinct titles equal —
        // would collapse them in a sort and is not allowed.
        if (expected !== actual && !(expected === 0 && actual !== 0)) {
          disagreements.push(
            `${JSON.stringify(a)} vs ${JSON.stringify(b)}: collator ${expected}, key ${actual}`,
          );
        }
      }
    }

    expect(disagreements).toEqual([]);
  });

  it("keeps long digit runs comparable with each other", () => {
    // Padded to their own length rather than truncated, so two twenty-digit
    // numbers still order correctly even though the field is ten wide.
    expect(byKey("id 10000000000000000001", "id 10000000000000000002")).toBe(
      -1,
    );
  });
});
