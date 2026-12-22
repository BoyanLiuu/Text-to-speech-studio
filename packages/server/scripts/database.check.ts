import { afterAll, describe, expect, it } from "vitest";
import { VERSION_CAPABILITIES } from "@readalong/shared/domain";
import { searchKey, titleSortKey } from "@readalong/shared/library";
import { prisma } from "../src/database/index.ts";

/**
 * Slice 1's evidence: the schema is real, and the invariants that protect a
 * recording are the database's rather than the application's.
 *
 * Four of them, in order: the same text is one snapshot, a snapshot cannot be
 * edited, one owner never sees another's documents, and deleting a document
 * takes its snapshots with it.
 *
 * **Not part of `pnpm test`**, by file name. The suite has to stay runnable with
 * no database at all — that is the whole bargain struck in `decisions.md`
 * (2026-12-19) when MSW was kept for the tests — so this is reached only through
 * `pnpm --filter @readalong/server verify:db`. Naming it `*.test.ts` would have
 * put a shared Supabase project in the path of `pnpm check`.
 *
 * It cleans up after itself because that database is shared with every other
 * app in this workspace — and it does so in `afterAll`, not at the end of the
 * test body. Cleanup written as the last statements of an `it` is skipped by
 * the very failure that makes cleaning up matter: a failed assertion aborts the
 * body, and the rows stay in a shared database until somebody notices.
 */
describe("the documents schema", () => {
  const identity = "user_mock_check";
  const strangerIdentity = `${identity}_stranger`;

  afterAll(async () => {
    // By identity rather than by remembered id, so a run that died before
    // recording an id still clears what it made. `deleteMany` is used
    // throughout: `delete` throws when there is nothing to delete, which would
    // turn successful cleanup of a clean database into a failure. Documents and
    // snapshots go with their owner by cascade.
    await prisma.user.deleteMany({
      where: { mockIdentity: { in: [identity, strangerIdentity] } },
    });
    // The pool holds up to DATABASE_POOL_MAX of the project's fifteen session
    // clients until `pg`'s idle timeout fires. Released explicitly, because the
    // other apps in this workspace are drawing on the same allowance.
    await prisma.$disconnect();
  });

  it("stores a document, isolates it by owner, and refuses to let a snapshot change", async () => {
    // Measured, not typed in. The hand-written 49 was wrong for a 50-code-point
    // string — in the one row this slice writes as evidence that the column
    // means code points rather than UTF-16 units.
    const text = "A reader that highlights words as they are spoken.";
    const codePointCount = [...text].length;
    const byteCount = Buffer.byteLength(text, "utf8");

    const user = await prisma.user.upsert({
      where: { mockIdentity: identity },
      update: {},
      create: { mockIdentity: identity },
    });

    const document = await prisma.document.create({
      data: {
        ownerId: user.id,
        title: "Slice 1 round trip",
        searchKey: searchKey("Slice 1 round trip"),
        titleSortKey: titleSortKey("Slice 1 round trip"),
        currentText: text,
        currentTextHash: "a".repeat(64),
        codePointCount,
      },
    });

    const snapshotData = {
      documentId: document.id,
      text: document.currentText,
      hash: document.currentTextHash,
      normalizationVersion: 1,
      codePointCount,
      byteCount,
    };
    const snapshot = await prisma.contentSnapshot.create({
      data: snapshotData,
    });

    // Asking for the same text twice must not make a second snapshot. The
    // generation cache matches on snapshots; two rows for one text would mean
    // two recordings of identical audio, each charged for.
    await expect(
      prisma.contentSnapshot.create({ data: snapshotData }),
    ).rejects.toThrow();

    // D011, enforced by the trigger rather than by care. A recording's timings
    // are byte offsets into this exact text; editing it points every highlight
    // at the wrong word.
    await expect(
      prisma.contentSnapshot.update({
        where: { id: snapshot.id },
        data: { text: "something else entirely" },
      }),
    ).rejects.toThrow(/append-only/);

    // Read back the way a route handler will: owner-scoped, newest first, with
    // the id tie-break that keeps pagination stable.
    const mine = await prisma.document.findMany({
      where: { ownerId: user.id, deletedAt: null },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    });
    expect(mine.map((row) => row.id)).toContain(document.id);

    // And the other direction, which is the one that matters. A second owner
    // with a document of their own must not appear in the first owner's list.
    //
    // This needs a real second row: the first version of this assertion asked
    // for `{ ownerId: A, NOT: { ownerId: A } }` and checked the answer was
    // empty, which is true of any database, with or without a filter, forever.
    const stranger = await prisma.user.upsert({
      where: { mockIdentity: strangerIdentity },
      update: {},
      create: { mockIdentity: strangerIdentity },
    });
    const theirDocument = await prisma.document.create({
      data: {
        ownerId: stranger.id,
        title: "Not yours",
        searchKey: searchKey("Not yours"),
        titleSortKey: titleSortKey("Not yours"),
        currentText: "Belongs to somebody else.",
        currentTextHash: "b".repeat(64),
        codePointCount: 25,
      },
    });

    const afterStranger = await prisma.document.findMany({
      where: { ownerId: user.id, deletedAt: null },
    });
    expect(afterStranger.map((row) => row.id)).not.toContain(theirDocument.id);

    // ---------------------------------------------------------------- keys
    //
    // The point of storing a folded key rather than folding in SQL: a search
    // typed without accents finds a title that has them, because both sides ran
    // the same function. `contains` on the key is the `LIKE '%…%'` the trigram
    // index serves.
    const accented = await prisma.document.create({
      data: {
        ownerId: user.id,
        title: "Le Café de Paris",
        searchKey: searchKey("Le Café de Paris"),
        titleSortKey: titleSortKey("Le Café de Paris"),
        currentText: "Un café, s'il vous plaît.",
        currentTextHash: "c".repeat(64),
        codePointCount: 25,
      },
    });

    const foundWithoutAccents = await prisma.document.findMany({
      where: {
        ownerId: user.id,
        searchKey: { contains: searchKey("cafe de") },
      },
    });
    expect(foundWithoutAccents.map((row) => row.id)).toContain(accented.id);

    // The claim `keys.ts` makes, checked against the column rather than against
    // itself: ordering by `title_sort_key` in Postgres agrees with ordering by
    // the same key in JavaScript. It did not, before the column was collated
    // `C` — `"a-b"` and `"a_b"` came back in opposite orders, because
    // `en_US.UTF-8` weights a hyphen and an underscore differently than their
    // bytes do. Two titles in a thousand, which is the failure the stored key
    // was introduced to prevent.
    const collationProbes = ["a-b", "a_b", "a b", "Chapter 2", "Chapter 10"];
    await prisma.document.createMany({
      data: collationProbes.map((probe) => ({
        ownerId: user.id,
        title: probe,
        searchKey: searchKey(probe),
        titleSortKey: titleSortKey(probe),
        currentText: probe,
        currentTextHash: "d".repeat(64),
        codePointCount: [...probe].length,
      })),
    });

    const fromDatabase = await prisma.document.findMany({
      where: { ownerId: user.id, title: { in: collationProbes } },
      orderBy: [{ titleSortKey: "asc" }, { id: "asc" }],
      select: { title: true },
    });
    const inJavaScript = [...collationProbes].sort((a, b) =>
      Buffer.compare(
        Buffer.from(titleSortKey(a), "utf8"),
        Buffer.from(titleSortKey(b), "utf8"),
      ),
    );
    expect(fromDatabase.map((row) => row.title)).toEqual(inJavaScript);

    // ------------------------------------------------------------ recordings
    const snapshotForVersion = await prisma.contentSnapshot.findFirstOrThrow({
      where: { documentId: document.id },
    });
    const version = await prisma.audioVersion.create({
      data: {
        documentId: document.id,
        snapshotId: snapshotForVersion.id,
        capability: "FULL",
        voiceId: "Joanna",
        languageCode: "en-US",
        durationMs: 94_100,
        sizeBytes: 1_500_000,
      },
    });
    expect(version.deleting).toBe(false);

    // Every capability the domain defines must be storable, and the list is
    // read from the domain rather than typed out — a CHECK written from memory
    // allowed only FULL and AUDIO_ONLY while `VERSION_CAPABILITIES` has four,
    // so the first MARKS_ONLY recording would have been refused by the database
    // as invalid data. Driving the loop from the enum means a fifth value fails
    // here until the constraint learns about it.
    for (const capability of VERSION_CAPABILITIES) {
      const stored = await prisma.audioVersion.create({
        data: {
          documentId: document.id,
          snapshotId: snapshotForVersion.id,
          capability,
          voiceId: "Joanna",
          languageCode: "en-US",
          sizeBytes: 1,
        },
      });
      expect(stored.capability).toBe(capability);
      await prisma.audioVersion.delete({ where: { id: stored.id } });
    }

    // The CHECK the contract cannot enforce. Zod validates what leaves the
    // server; this is what may enter the table.
    await expect(
      prisma.audioVersion.create({
        data: {
          documentId: document.id,
          snapshotId: snapshotForVersion.id,
          capability: "full",
          voiceId: "Joanna",
          languageCode: "en-US",
          sizeBytes: 1,
        },
      }),
    ).rejects.toThrow();

    // Zero is not a short recording, it is a missing measurement — and NULL
    // already says that. Two values for one state is what the CHECK refuses.
    await expect(
      prisma.audioVersion.create({
        data: {
          documentId: document.id,
          snapshotId: snapshotForVersion.id,
          capability: "FULL",
          voiceId: "Joanna",
          languageCode: "en-US",
          durationMs: 0,
          sizeBytes: 1,
        },
      }),
    ).rejects.toThrow();

    // Deleting a document takes its snapshots with it. Asserted rather than
    // assumed, because `onDelete: Cascade` is declared in the schema and
    // generated into SQL, and a schema edit could silently drop it.
    await prisma.document.delete({ where: { id: document.id } });
    expect(
      await prisma.contentSnapshot.count({
        where: { documentId: document.id },
      }),
    ).toBe(0);
  });
});
