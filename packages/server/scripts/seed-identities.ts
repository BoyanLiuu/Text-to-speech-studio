import { prisma } from "../src/database/index.ts";

/**
 * The three identities phase 1 runs as, as rows.
 *
 * Two allowlisted, because one proves nothing: every list is owner-scoped, and
 * the only way to see that the scoping is real is to switch user and watch the
 * data change. The third is authenticated and NOT allowlisted — D009 makes
 * those different states, and a denial path has to be reachable to be designed.
 *
 * Idempotent, and it **does** rewrite `allowlisted` on an existing row — this
 * file is the development statement of record for who may be admitted. Worth
 * knowing before you revoke an allowlist by hand to exercise the denial path:
 * a re-run grants it straight back. (The first version of this comment claimed
 * the opposite of what the code does.)
 *
 * Run with `pnpm --filter @readalong/server seed`.
 */
const IDENTITIES = [
  {
    mockIdentity: "user_mock_boyan",
    displayName: "Boyan Liu",
    email: "boyan@example.test",
    allowlisted: true,
  },
  {
    mockIdentity: "user_mock_reader",
    displayName: "Second Reader",
    email: "reader@example.test",
    allowlisted: true,
  },
  {
    mockIdentity: "user_mock_outsider",
    displayName: "Not On The List",
    email: "outsider@example.test",
    allowlisted: false,
  },
] as const;

for (const identity of IDENTITIES) {
  const { mockIdentity, ...fields } = identity;
  const user = await prisma.user.upsert({
    where: { mockIdentity },
    update: fields,
    create: identity,
  });
  console.log(
    `  ${user.mockIdentity?.padEnd(20)} ${user.id}  allowlisted=${user.allowlisted}`,
  );
}

await prisma.$disconnect();
