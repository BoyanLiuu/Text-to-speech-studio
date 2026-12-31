import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/database/index.ts";
import { resolveIdentity } from "../src/identity/resolve.ts";

/**
 * The authorization boundary, tested by **denial**.
 *
 * `resolveIdentity` does not call `auth()` — the web app's `authorized` wrapper
 * does and passes the subject in — so these cases need no Clerk mock at all.
 * That separation is the whole reason for the parameter, and it is what lets the
 * rule be tested against real rows in a node environment.
 *
 * Nearly all of them are denials, deliberately: CLAUDE.md asks for denial
 * specifically because a test showing the owner can read their own data passes
 * just as well with authorization deleted.
 *
 * A `*.check.ts` rather than a unit test, because this reads the `users` table
 * and the suite behind `pnpm check` has to stay runnable with no database.
 * Stubbing Prisma would test a stub: the thing under test is whether a real row
 * with `allowlisted = false` is refused.
 *
 * ### What this file used to be
 *
 * Twice as long, and most of it tested the `MOCK_IDENTITY` header — a flag that
 * decided whether a client-supplied identity header was believed. Those cases
 * went with the code. The surviving ones never referenced it, which is what
 * made deleting the flag a deletion rather than a rewrite.
 */
describe("resolveIdentity", () => {
  const allowed = "user_clerk_check_allowed";
  const refused = "user_clerk_check_refused";

  beforeAll(async () => {
    await prisma.user.upsert({
      where: { clerkUserId: allowed },
      update: { allowlisted: true },
      create: { clerkUserId: allowed, allowlisted: true },
    });
    await prisma.user.upsert({
      where: { clerkUserId: refused },
      update: { allowlisted: false },
      create: { clerkUserId: refused, allowlisted: false },
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: { clerkUserId: { in: [allowed, refused] } },
    });
    await prisma.$disconnect();
  });

  it("admits an allowlisted subject", async () => {
    const result = await resolveIdentity(allowed);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.user.clerkUserId).toBe(allowed);
  });

  it("refuses a subject whose account is not allowlisted", async () => {
    // D009's state, now reachable through a real identity provider: signed in,
    // and still not admitted. The assertion that fails if the allowlist check is
    // skipped on the Clerk path only.
    const result = await resolveIdentity(refused);
    expect(result).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
  });

  it("creates a row for an unknown subject, and refuses it", async () => {
    /**
     * The two halves together, because either alone is wrong.
     *
     * Creating and admitting would let anybody with a Google account in.
     * Refusing without creating is what shipped first: the person saw a refusal
     * with no way forward and left no trace to allowlist, so there was nothing
     * to act on.
     */
    const unknown = "user_clerk_check_unknown";
    try {
      const result = await resolveIdentity(unknown);
      expect(result).toMatchObject({ ok: false, code: "NOT_ALLOWED" });

      const row = await prisma.user.findUnique({
        where: { clerkUserId: unknown },
      });
      expect(row, "the row should exist now").not.toBeNull();
      // The column's default, never written here — admitting is a deliberate
      // act and the decision lives in one place.
      expect(row?.allowlisted).toBe(false);
    } finally {
      await prisma.user.deleteMany({ where: { clerkUserId: unknown } });
    }
  });

  it("creates it once, however many requests arrive together", async () => {
    // `clerkUserId` is unique, so a find-then-create loses a race with a
    // constraint violation on a read path. Ten at once is the cheapest way to
    // show the upsert does not.
    const unknown = "user_clerk_check_racing";
    try {
      const results = await Promise.all(
        Array.from({ length: 10 }, () => resolveIdentity(unknown)),
      );
      for (const result of results) {
        expect(result).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
      }
      expect(await prisma.user.count({ where: { clerkUserId: unknown } })).toBe(
        1,
      );
    } finally {
      await prisma.user.deleteMany({ where: { clerkUserId: unknown } });
    }
  });

  it("does not undo an allowlist entry on a later request", async () => {
    // `update: {}` is what makes the upsert a no-op for an existing row. An
    // `update` that rewrote any field would be a read path quietly overwriting
    // the one column a human sets by hand.
    const result = await resolveIdentity(allowed);
    expect(result.ok).toBe(true);
    const row = await prisma.user.findUnique({
      where: { clerkUserId: allowed },
    });
    expect(row?.allowlisted).toBe(true);
  });

  it("refuses when nobody is signed in", async () => {
    // The whole of the pre-Clerk mechanism, as one assertion: with no subject
    // there is no session, and nothing a caller can send changes that. The flag
    // and the header this replaced are gone from the codebase entirely.
    const result = await resolveIdentity(null);
    expect(result).toMatchObject({ ok: false, code: "UNAUTHENTICATED" });
  });
});
