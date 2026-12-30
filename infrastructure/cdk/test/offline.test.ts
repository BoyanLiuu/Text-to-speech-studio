import { execFile } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const here = new URL("..", import.meta.url).pathname;

/**
 * That `cdk synth` touches no AWS account, proved rather than asserted in prose.
 *
 * M07's acceptance criterion is "verify no external calls or AWS credentials",
 * and a comment saying "we avoid lookups" is the kind of claim that stays true
 * until somebody adds a `Vpc.fromLookup` to solve a real problem. This runs the
 * real CLI with the entire AWS environment stripped and checks what it produced.
 *
 * The sharpest signal is `cdk.context.json`. CDK writes that file to cache the
 * answers to environment lookups — so **its existence is the evidence that
 * something reached out**, whatever the stacks claim. Asserting its absence
 * catches a lookup added anywhere, including in a dependency's construct.
 *
 * Slow, because it spawns the CLI. Worth it: everything cheaper than this tests
 * the code's intentions rather than the tool's behaviour.
 */

/** The variables that would let the SDK find an account, all of them. */
const AWS_VARIABLES = [
  "AWS_PROFILE",
  "AWS_DEFAULT_PROFILE",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
  "AWS_CONTAINER_CREDENTIALS_FULL_URI",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "AWS_ROLE_ARN",
] as const;

const withoutAws = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  for (const name of AWS_VARIABLES) delete env[name];
  // A directory with no credentials file, so a profile on disk cannot be found
  // either. `HOME` is where the SDK looks for `~/.aws`.
  env.HOME = join(here, "cdk.out", "no-home");
  env.AWS_CONFIG_FILE = join(here, "cdk.out", "no-home", "config");
  env.AWS_SHARED_CREDENTIALS_FILE = join(
    here,
    "cdk.out",
    "no-home",
    "credentials",
  );
  return env;
};

describe("synthesising offline", () => {
  it("produces all four templates with no AWS environment at all", async () => {
    const context = join(here, "cdk.context.json");
    // Removed first, so a file left by an earlier run cannot make this pass.
    rmSync(context, { force: true });

    const { stdout, stderr } = await run(
      "pnpm",
      [
        "exec",
        "cdk",
        "synth",
        "--all",
        "--quiet",
        // Supplied explicitly, because it has no default — see
        // `requiredContext`. A test that relied on a baked-in origin would be
        // asserting against the placeholder this removed.
        "-c",
        "webOrigin=https://readalong.test",
        // Likewise: public repository, so the address is never a literal.
        "-c",
        "alertEmail=alerts@readalong.test",
      ],
      { cwd: here, env: withoutAws() },
    );

    const templates = (await readdir(join(here, "cdk.out"))).filter((name) =>
      name.endsWith(".template.json"),
    );
    expect(templates.sort()).toEqual([
      "ReadalongStudio-Cost.template.json",
      "ReadalongStudio-Iam.template.json",
      "ReadalongStudio-Processing.template.json",
      "ReadalongStudio-Storage.template.json",
    ]);

    // The evidence. CDK writes this to cache environment lookups, so its absence
    // is the strongest available statement that nothing was looked up.
    expect(existsSync(context), "cdk.context.json was written").toBe(false);

    // And no warning, because a synth that warns on every run trains whoever
    // reads it to ignore the next one.
    expect(stderr).not.toMatch(/warning/i);
    expect(stdout + stderr).not.toMatch(
      /credential|Unable to resolve AWS account/i,
    );
  }, 180_000);

  it("refuses to synthesize without the origin it must be told", async () => {
    // The other half of the same guarantee: a required deploy-time input makes a
    // missing value loud. Before this the bucket carried `https://localhost`
    // with a comment promising M09 would fix it, which is how a wrong value
    // reaches a deploy — it reads as considered.
    await expect(
      run("pnpm", ["exec", "cdk", "synth", "--all", "--quiet"], {
        cwd: here,
        env: withoutAws(),
      }),
    ).rejects.toThrow(/Missing required context "webOrigin"/);
  }, 180_000);

  it("pins no account or region into any template", async () => {
    /**
     * An environment-agnostic stack is what keeps synth local: pinning
     * `{ account, region }` makes CDK resolve availability zones and similar
     * against that account.
     *
     * Checked in the manifest rather than the template, because that is where
     * CDK records the environment it resolved — `aws://unknown-account/unknown-region`
     * is the shape of "decided at deploy time".
     */
    const manifest = JSON.parse(
      await readFile(join(here, "cdk.out", "manifest.json"), "utf8"),
    ) as { artifacts: Record<string, { environment?: string }> };

    const environments = Object.values(manifest.artifacts)
      .map((artifact) => artifact.environment)
      .filter((value): value is string => value !== undefined);

    expect(environments.length).toBeGreaterThan(0);
    for (const environment of environments) {
      expect(environment).toBe("aws://unknown-account/unknown-region");
    }
  });

  it("uses no lookup that would need credentials", async () => {
    // The static half of the same guarantee, and the one that names the thing to
    // avoid. `fromLookup` is the family of calls that contacts AWS during synth;
    // the test above catches the consequence, this catches the cause and says
    // what it is called.
    const sources = await readdir(join(here, "lib"));
    for (const file of sources) {
      const text = await readFile(join(here, "lib", file), "utf8");
      const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
      expect(code, `${file} uses a lookup`).not.toMatch(/fromLookup/);
    }
  });
});
