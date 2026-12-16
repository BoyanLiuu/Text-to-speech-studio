import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The guard that keeps mock authentication off a reachable deployment.
 *
 * `MOCK_API_ENABLED` is evaluated when the module is first imported, so each
 * case needs its own instance with the environment already set — hence
 * `vi.resetModules()` and a dynamic import rather than a top-level one.
 */
const loadWith = async (value: string | undefined) => {
  vi.resetModules();
  if (value === undefined) {
    vi.stubEnv("NEXT_PUBLIC_MOCK_API", "");
  } else {
    vi.stubEnv("NEXT_PUBLIC_MOCK_API", value);
  }
  return import("./enabled");
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("assertMockApiEnabled", () => {
  it("throws when the flag is absent", async () => {
    // This is the whole control. Phase 1's sign-in screen hands an allowlisted
    // session to whoever clicks a button, and the allowlist is the only thing
    // between a visitor and a paid Polly call. A build nobody deliberately
    // marked as a prototype must grant nothing.
    //
    // The earlier version of this guard keyed off `NODE_ENV === "production"`
    // and was never called from anywhere — `next build && next start` served a
    // fully working mock sign-in. That is the regression this test exists for.
    const { assertMockApiEnabled } = await loadWith(undefined);

    expect(() => assertMockApiEnabled("Mock sign-in")).toThrow(
      /NEXT_PUBLIC_MOCK_API/,
    );
  });

  it("throws on any value other than the exact opt-in", async () => {
    // Truthiness would accept "false", "0" and "disabled" — the three values
    // someone reaches for when they mean the opposite.
    for (const value of ["false", "0", "disabled", "true", "1", "yes"]) {
      const { assertMockApiEnabled } = await loadWith(value);
      expect(
        () => assertMockApiEnabled("Mock sign-in"),
        `NEXT_PUBLIC_MOCK_API="${value}" must not enable mocks`,
      ).toThrow();
    }
  });

  it("permits mocks when explicitly enabled", async () => {
    const { assertMockApiEnabled, MOCK_API_ENABLED } =
      await loadWith("enabled");

    expect(MOCK_API_ENABLED).toBe(true);
    expect(() => assertMockApiEnabled("Mock sign-in")).not.toThrow();
  });
});

describe("the guard is actually wired up", () => {
  it("blocks a mock sign-in", async () => {
    // A guard nobody calls is the defect this whole file replaces, so the call
    // site is asserted rather than assumed.
    await loadWith(undefined);
    const { signIn } = await import("./session");

    expect(() => signIn("boyan")).toThrow(/NEXT_PUBLIC_MOCK_API/);
  });

  it("blocks the mock API from starting", async () => {
    await loadWith(undefined);
    const { startMockApi } = await import("./browser");

    await expect(startMockApi()).rejects.toThrow(/NEXT_PUBLIC_MOCK_API/);
  });
});
