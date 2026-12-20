import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/database";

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
        currentText: "Belongs to somebody else.",
        currentTextHash: "b".repeat(64),
        codePointCount: 25,
      },
    });

    const afterStranger = await prisma.document.findMany({
      where: { ownerId: user.id, deletedAt: null },
    });
    expect(afterStranger.map((row) => row.id)).not.toContain(theirDocument.id);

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
