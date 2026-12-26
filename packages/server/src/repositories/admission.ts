import { type ApiErrorCode } from "@readalong/shared/domain";
import { STAGE_TYPES } from "@readalong/shared/domain";
import { RATE, formatMicrodollars } from "@readalong/shared/limits";
import { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "../database/index.ts";
import { jobsOf, readBudget, runningCount } from "./budget.ts";
import { readControls } from "./controls.ts";
import { recordLedgerEvent } from "./ledger.ts";
import { withGlobalQuotaLock } from "./locks.ts";

/**
 * Admitting a generation, or refusing it.
 *
 * **This is the one piece of M05 the mock could not stand in for.** Phase 1's
 * admission is a sequence of reads over local storage — fetch the jobs, count
 * the running ones, compare against two, write — and that is correct only
 * because one browser tab is the sole writer. With a real server, two tabs
 * pressing Generate at the same moment both read "one running", both pass the
 * two-at-once check, and both reserve money that nothing accounts for.
 *
 * So the whole decision happens inside one transaction that begins by taking a
 * **row lock on the owner**:
 *
 * ```sql
 * SELECT id FROM users WHERE id = $1 FOR UPDATE
 * ```
 *
 * Two admissions for the same account serialise on that row; admissions for
 * different accounts do not block each other at all, because the lock is per
 * owner and every limit it protects is per owner too. The alternative —
 * `SERIALIZABLE` — would make Postgres detect the conflict and abort one side
 * with a retryable error, which means writing retry logic for a case this lock
 * simply prevents.
 *
 * **Usage stays derived from the jobs, not held in a counter.** §7 lists a
 * `UsageBucket` with its own counters, and that arrives with settlement at M06
 * where releases and corrections give an append-only ledger something to say.
 * Until then a counter would be a second answer to "what has been reserved",
 * and the mock's own note argues the point: "a dashboard whose three numbers do
 * not add up is worse than no dashboard". Counting inside the lock costs one
 * aggregate per admission and cannot disagree with itself.
 *
 * The order of the checks is the mock's, and it is deliberate: the cheapest and
 * most reassuring refusals come first, and **the reservation is taken last**, so
 * a refused request has reserved nothing and occupied no slot. Every refusal
 * message in the UI says exactly that.
 */

export type AdmissionRefusal = {
  readonly ok: false;
  readonly code: ApiErrorCode;
  readonly message: string;
};

export type AdmissionOutcome =
  | AdmissionRefusal
  /** An identical recording already exists; nothing was charged. */
  | { readonly ok: true; readonly kind: "cached"; readonly versionId: string }
  /** A retried POST carrying a key this owner has already used. */
  | {
      readonly ok: true;
      readonly kind: "replayed";
      readonly jobId: string;
      readonly reservedMicrodollars: number;
    }
  | {
      readonly ok: true;
      readonly kind: "admitted";
      readonly jobId: string;
      readonly reservedMicrodollars: number;
    };

const refuse = (code: ApiErrorCode, message: string): AdmissionRefusal => ({
  ok: false,
  code,
  message,
});

export type AdmissionInput = {
  readonly ownerId: string;
  readonly documentId: string;
  readonly voiceId: string;
  readonly languageCode: string;
  /** The document's canonical text and its hash, recomputed by the caller. */
  readonly canonicalText: string;
  readonly snapshotHash: string;
  readonly normalizationVersion: number;
  readonly codePointCount: number;
  readonly utf8ByteCount: number;
  /** From `judgeEstimate`, which the caller runs against the available budget. */
  readonly reservedMicrodollars: number;
  readonly estimatedDurationMs: number;
  readonly idempotencyKey: string | null;
  /**
   * A stable description of what was asked for, compared when a key repeats.
   * Built by the caller from the request, not from anything this function
   * derives, so "the same request" means the same words the client sent.
   */
  readonly requestFingerprint: string;
};

export const admitGeneration = async (
  input: AdmissionInput,
): Promise<AdmissionOutcome> =>
  prisma.$transaction(
    async (tx) => {
      // The shared allowance first, always, and before the owner's row. The
      // cap is one bill across every account, so the row lock below cannot
      // serialize it; the fixed order is what keeps the two locks from
      // deadlocking. See `locks.ts`.
      await withGlobalQuotaLock(tx);

      // The owner's lock. Everything below reads and writes under both, so no
      // two admissions for this owner can interleave.
      //
      // `$queryRaw` because Prisma has no `FOR UPDATE`, and qualified because the
      // runtime connection's `search_path` does not include this schema.
      const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "text_to_speech_studio"."users"
      WHERE id = ${input.ownerId}::uuid
      FOR UPDATE
    `;
      if (locked.length === 0) {
        // The account vanished between authorization and here. Not reachable
        // through the UI; reachable through a deletion racing a generation.
        return refuse("NOT_FOUND", "No such account.");
      }

      /**
       * The switch, before anything is looked up or reserved.
       *
       * §10 checks it "at admission and worker submission". First here because
       * every check below this line costs a query, and because a refusal that
       * arrives before the document is read cannot leak whether the document
       * exists — the switch is a property of the product, not of the request.
       */
      const controls = await readControls(tx);
      if (!controls.generationEnabled) {
        return refuse(
          "GENERATION_DISABLED",
          "Generating speech is paused. Nothing was started, reserved or charged.",
        );
      }

      const document = await tx.document.findFirst({
        where: {
          id: input.documentId,
          ownerId: input.ownerId,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (document === null) {
        return refuse("NOT_FOUND", "No such document.");
      }

      // A retried POST gets the first answer back, before any check runs again.
      // Re-running them could refuse a request that already succeeded, and a
      // reservation already taken would be taken twice.
      if (input.idempotencyKey !== null) {
        const replay = await tx.generationJob.findUnique({
          where: {
            ownerId_idempotencyKey: {
              ownerId: input.ownerId,
              idempotencyKey: input.idempotencyKey,
            },
          },
          select: {
            id: true,
            reservedMicrodollars: true,
            requestFingerprint: true,
          },
        });
        if (
          replay !== null &&
          replay.requestFingerprint !== input.requestFingerprint
        ) {
          // §8: same owner and key, different request. Returning the first job
          // would answer a question nobody asked — POST document B under
          // document A's key got A's job back and started nothing for B.
          return refuse(
            "IDEMPOTENCY_CONFLICT",
            "This idempotency key was already used for a different request.",
          );
        }
        if (replay !== null) {
          return {
            ok: true,
            kind: "replayed",
            jobId: replay.id,
            reservedMicrodollars: replay.reservedMicrodollars,
          };
        }
      }

      // Cache hit: this exact text, in this exact voice, already recorded. Scoped
      // to owner, document, snapshot and voice — never across documents.
      const cached = await tx.audioVersion.findFirst({
        where: {
          documentId: input.documentId,
          voiceId: input.voiceId,
          capability: "FULL",
          deleting: false,
          snapshot: { hash: input.snapshotHash },
        },
        select: { id: true },
      });
      if (cached !== null) {
        return { ok: true, kind: "cached", versionId: cached.id };
      }

      /**
       * This exact recording is already being made.
       *
       * The cache above matches *finished* versions and a running job has
       * produced none, so without this two tabs — or one double click, since the
       * client mints a fresh random key per attempt on purpose — both pass the
       * at-once limit and create two jobs for the same document, snapshot and
       * voice, each reserving the full amount. The same text is then synthesized
       * and charged twice.
       *
       * The mock refuses it with `DUPLICATE_IN_FLIGHT` on exactly these grounds:
       * a client that asked anyway must not be able to pay twice for the same
       * synthesis. The real one did not, which is the drift this milestone keeps
       * finding.
       *
       * Matched on document, voice and *snapshot* here, where the mock is
       * coarser — the hash is known in this transaction, so there is no need to
       * be approximate about it.
       */
      const inFlight = await tx.generationJob.findFirst({
        where: {
          ownerId: input.ownerId,
          documentId: input.documentId,
          voiceId: input.voiceId,
          snapshot: { hash: input.snapshotHash },
          audioVersionId: null,
          stages: {
            some: {
              state: {
                in: ["PENDING", "SUBMITTING", "WAITING_PROVIDER", "VALIDATING"],
              },
            },
          },
        },
        select: { id: true },
      });
      if (inFlight !== null) {
        return refuse(
          "DUPLICATE_IN_FLIGHT",
          "This recording is already being made. Nothing was started, reserved or charged.",
        );
      }

      /**
       * Concurrency counts jobs that are *working*, which is not the same as jobs
       * that are not finished.
       *
       * A job awaiting reconciliation is unresolved but occupies no worker — it is
       * waiting for evidence about a call already made. Counting it would mean one
       * ambiguous outcome disabled the product, because nothing resolves it on its
       * own. Its **reservation** still stands; that is the budget's concern, below.
       */
      // The same budget function retry uses, read inside the same locks. Two
      // copies of "what has been reserved" is how the usage page and the
      // decision that spends money stop agreeing.
      const budget = await readBudget(tx);
      const ownJobs = jobsOf(budget, input.ownerId);

      if (runningCount(ownJobs) >= RATE.concurrentJobsPerUser) {
        return refuse(
          "CONCURRENCY_EXCEEDED",
          `${RATE.concurrentJobsPerUser} generations are already running. Wait for one to finish — this is a limit on at-once, not on today.`,
        );
      }

      /**
       * The global at-once limit, which had never been enforced.
       *
       * `RATE.concurrentJobsGlobal` is three and was defined in
       * `packages/shared` and read by nothing: with two allowed per user, four
       * accounts could have eight provider calls outstanding against a limit of
       * three. It protects the provider's throughput rather than the bill, which
       * is why it is a "try again shortly" like the per-user one and not a
       * refusal the user can do anything about.
       *
       * Counted by the same `runningCount` as the per-user limit, so the two
       * cannot drift apart on what "in flight" means.
       */
      if (runningCount(budget.allJobs) >= RATE.concurrentJobsGlobal) {
        return refuse(
          "CONCURRENCY_EXCEEDED",
          `${RATE.concurrentJobsGlobal} generations are already running across every account, which is the shared limit. Wait for one to finish.`,
        );
      }

      const startOfDay = new Date();
      startOfDay.setUTCHours(0, 0, 0, 0);
      const startedToday = ownJobs.filter(
        (job) => job.createdAt >= startOfDay,
      ).length;
      if (startedToday >= RATE.jobsPerUserPerDay) {
        return refuse(
          "RATE_LIMITED",
          `${RATE.jobsPerUserPerDay} generations have been started today, which is the daily limit.`,
        );
      }

      /**
       * The budget, checked **inside the lock** like everything else.
       *
       * The check the concurrency limit gets the attention for and that matters
       * just as much: two admissions each reading "enough left" and each
       * reserving would commit more than the cap. Outside the transaction it is
       * a read whose answer is stale before it is used.
       *
       * Reserved is every job that has not settled — including one awaiting
       * reconciliation, whose money is committed until evidence arrives.
       * Consumed is what settled. Derived from the jobs rather than held in a
       * counter, so the three figures on the usage page cannot fail to add up
       * to the cap.
       */
      if (input.reservedMicrodollars > budget.available) {
        return refuse(
          "QUOTA_EXCEEDED",
          `This needs ${formatMicrodollars(input.reservedMicrodollars)} and only ${formatMicrodollars(Math.max(0, budget.available))} is left this month.`,
        );
      }

      // The snapshot this recording will be bound to. Found or created — asking
      // for the same text twice must not make a second snapshot, which the unique
      // index enforces and this honours rather than relies on.
      const snapshot = await tx.contentSnapshot.upsert({
        where: {
          documentId_hash_normalizationVersion: {
            documentId: input.documentId,
            hash: input.snapshotHash,
            normalizationVersion: input.normalizationVersion,
          },
        },
        update: {},
        create: {
          documentId: input.documentId,
          text: input.canonicalText,
          hash: input.snapshotHash,
          normalizationVersion: input.normalizationVersion,
          codePointCount: input.codePointCount,
          byteCount: input.utf8ByteCount,
        },
        select: { id: true },
      });

      // Last of all: the reservation and the job, together.
      const job = await tx.generationJob.create({
        data: {
          ownerId: input.ownerId,
          documentId: input.documentId,
          snapshotId: snapshot.id,
          voiceId: input.voiceId,
          languageCode: input.languageCode,
          reservedMicrodollars: input.reservedMicrodollars,
          // Two stages, so half each, fixed now. The total grows with every retry
          // and cannot be halved back later — halving an accumulated total charged
          // each retry half as much again as the one before it.
          perStageMicrodollars: Math.round(input.reservedMicrodollars / 2),
          estimatedDurationMs: input.estimatedDurationMs,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: input.requestFingerprint,
          stages: {
            create: [
              { type: "AUDIO", state: "PENDING" },
              { type: "MARKS", state: "PENDING" },
            ],
          },
        },
        select: {
          id: true,
          reservedMicrodollars: true,
          perStageMicrodollars: true,
        },
      });

      /**
       * The reservation, as two recorded events — one per stage.
       *
       * Per stage rather than one entry for the job, because that is the unit a
       * retry adds to: a single job-level event could not be followed by a
       * second one for the retried stage without the two disagreeing about what
       * the job had committed. §4 reserves "each authorized stage and retries",
       * and this is that sentence as rows.
       *
       * Inside the same transaction as the job, so the record and the money it
       * describes commit together or not at all.
       */
      for (const stage of STAGE_TYPES) {
        await recordLedgerEvent(tx, {
          ownerId: input.ownerId,
          jobId: job.id,
          kind: "RESERVE",
          microdollars: job.perStageMicrodollars,
          stage,
          attempt: 1,
        });
      }

      return {
        ok: true,
        kind: "admitted",
        jobId: job.id,
        reservedMicrodollars: job.reservedMicrodollars,
      };
    },
    {
      // The lock provides the isolation, so the default level is enough, and
      // `Serializable` would add abort-and-retry handling for a conflict the
      // lock already prevents.
      //
      // The timeouts are not decoration. Prisma's default is 5 s for the whole
      // interactive transaction, and time spent *blocked on `FOR UPDATE`* counts
      // against it — so with several admissions queued behind one another the
      // ones at the back threw `P2028` and the caller got a Next 500 rather than
      // the refusal the queue existed to produce. `maxWait` is how long to wait
      // for a connection from a pool of five.
      maxWait: 10_000,
      timeout: 20_000,

      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    },
  );
