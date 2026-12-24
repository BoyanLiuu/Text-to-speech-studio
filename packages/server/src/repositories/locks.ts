import { Prisma } from "../generated/prisma/client.ts";

/**
 * The lock that serializes decisions against the shared allowance.
 *
 * ### Why the owner row is not enough
 *
 * Admission locks the caller's `users` row, which makes two admissions *for one
 * account* take turns. The synthesis cap and the storage quota are not per
 * account — they are one bill and one bucket (ARCHITECTURE.md §10) — so two
 * admissions for two *different* accounts lock two different rows, both read
 * "enough left", and both reserve. The row lock cannot express a limit that is
 * not about a row.
 *
 * ### Why an advisory lock rather than a bucket row
 *
 * ARCHITECTURE.md §7 lists a `UsageBucket` entity with "reserved and consumed
 * counters; transactional lock/conditional update". The counters are
 * deliberately not built: `readBudget` derives both figures from the jobs, and a
 * counter is a second answer to "what has been reserved" that can drift from the
 * jobs it summarises — the mistake §7's own sibling entity, the append-only
 * ledger, exists to avoid. What the bucket row would really have provided is
 * *something to lock*, and `pg_advisory_xact_lock` is that without a table whose
 * only purpose is to be locked.
 *
 * Revisit at M06 slice 2 or later if deriving ever gets slow enough to need
 * counters; the ledger lands first and is the thing counters would be checked
 * against.
 *
 * ### The pooler
 *
 * `_xact_` matters. The lock is held to the end of the transaction and released
 * by `COMMIT` or `ROLLBACK`, so it is safe over a transaction pooler, which may
 * hand the connection to somebody else the moment the transaction ends. The
 * session-scoped variants (`pg_advisory_lock`) would leak a lock onto a pooled
 * connection and eventually wedge every writer. Never use those here.
 *
 * The key is arbitrary but fixed, and must stay fixed: a changed key is a lock
 * nobody else is taking.
 */
const GLOBAL_QUOTA_LOCK_KEY = 43_061_223;

/**
 * Take the shared-allowance lock, then run the rest of the transaction.
 *
 * **Always before the owner's row lock.** Both admission and retry take both,
 * and taking them in one order everywhere is what keeps two transactions from
 * each holding what the other wants. Global first is the easy order to
 * remember and to check in review: the wider lock is the outer one.
 *
 * Blocks rather than failing. A caller that could not get the lock has not been
 * refused — it is behind somebody else's decision about the same pot, which is
 * exactly the serialization asked for. `$transaction`'s `maxWait`/`timeout`
 * bound how long that can last.
 */
export const withGlobalQuotaLock = async (
  tx: Prisma.TransactionClient,
): Promise<void> => {
  // `$executeRaw`, not `$queryRaw`: the function returns `void`, and asking
  // Prisma to deserialize a result set with a void column fails with "Failed to
  // deserialize column of type 'void'" — every admission and retry a 500.
  // Nothing reads the result anyway; the effect is the lock.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${GLOBAL_QUOTA_LOCK_KEY}::bigint)`;
};
