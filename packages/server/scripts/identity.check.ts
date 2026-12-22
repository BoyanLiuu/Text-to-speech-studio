import { MOCK_IDENTITY_HEADER } from "@readalong/shared/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/database/index.ts";
import { resolveIdentity } from "../src/identity/resolve.ts";

/**
 * The authorization boundary, tested by **denial**.
 *
 * It had no tests at all — `packages/server` ran `vitest --passWithNoTests` —
 * and the four branches were verified only by curl against a running server. A
 * hand check proves the code worked once; it does not fail when somebody
 * inverts `if (!user.allowlisted)`, and CLAUDE.md asks for denial specifically
 * because a test showing the owner can read their own data passes just as well
 * with authorization deleted.
 *
 * A `*.check.ts` rather than a unit test, because `resolveIdentity` reads the
 * `users` table and the suite behind `pnpm check` has to stay runnable with no
 * database. Stubbing Prisma would test a stub: the thing under test is whether
 * a real row with `allowlisted = false` is refused.
 *
 * `MOCK_IDENTITY` is set and restored around each case rather than assumed,
 * since the flag is the first of the two gates and the vitest process inherits
 * whatever the shell had.
 */
describe("resolveIdentity", () => {
  const allowed = "user_mock_check_allowed";
  const refused = "user_mock_check_refused";
  const original = process.env.MOCK_IDENTITY;

  const headersFor = (identity: string | null): Headers => {
    const headers = new Headers();
    if (identity !== null) headers.set(MOCK_IDENTITY_HEADER, identity);
    return headers;
  };

  beforeAll(async () => {
    await prisma.user.upsert({
      where: { mockIdentity: allowed },
      update: { allowlisted: true },
      create: { mockIdentity: allowed, allowlisted: true },
    });
    await prisma.user.upsert({
      where: { mockIdentity: refused },
      update: { allowlisted: false },
      create: { mockIdentity: refused, allowlisted: false },
    });
  });

  afterAll(async () => {
    if (original === undefined) delete process.env.MOCK_IDENTITY;
    else process.env.MOCK_IDENTITY = original;
    await prisma.user.deleteMany({
      where: { mockIdentity: { in: [allowed, refused] } },
    });
    await prisma.$disconnect();
  });

  it("refuses a valid identity when the flag is not set", async () => {
    // The security property, and the one a hand test reported as `000` once
    // because no server was listening. With the flag unset there are no
    // sessions of any kind, however well-formed the request.
    delete process.env.MOCK_IDENTITY;
    const result = await resolveIdentity(headersFor(allowed));

    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("refuses a flag value that is not exactly 'enabled'", async () => {
    // `=== "enabled"`, not truthiness. `MOCK_IDENTITY=false` and
    // `MOCK_IDENTITY=0` are both non-empty strings and would admit everybody
    // under a truthy check.
    for (const value of ["false", "0", "disabled", "ENABLED", "1"]) {
      process.env.MOCK_IDENTITY = value;
      const result = await resolveIdentity(headersFor(allowed));
      expect(result.ok, `MOCK_IDENTITY=${value} must not grant a session`).toBe(
        false,
      );
    }
  });

  describe("with the flag set", () => {
    beforeAll(() => {
      process.env.MOCK_IDENTITY = "enabled";
    });

    it("refuses a request with no header", async () => {
      const result = await resolveIdentity(headersFor(null));
      expect(result).toMatchObject({ ok: false, code: "UNAUTHENTICATED" });
    });

    it("refuses an empty header", async () => {
      const result = await resolveIdentity(headersFor(""));
      expect(result).toMatchObject({ ok: false, code: "UNAUTHENTICATED" });
    });

    it("refuses an identity with no row", async () => {
      // Unauthenticated rather than not-allowed: there is no account, so there
      // is nothing to allow. The two have different answers in the UI.
      const result = await resolveIdentity(headersFor("user_mock_nobody"));
      expect(result).toMatchObject({ ok: false, code: "UNAUTHENTICATED" });
    });

    it("refuses an account that exists and is not allowlisted", async () => {
      // D009's own state. This is the assertion that fails if the allowlist
      // check is inverted or removed, and nothing else in the suite does.
      const result = await resolveIdentity(headersFor(refused));
      expect(result).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    });

    it("admits an allowlisted account, and says which one", async () => {
      const result = await resolveIdentity(headersFor(allowed));
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("unreachable");
      expect(result.user.mockIdentity).toBe(allowed);
      expect(result.user.allowlisted).toBe(true);
    });
  });
});
