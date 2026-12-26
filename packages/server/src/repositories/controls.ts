import { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "../database/index.ts";

/**
 * Reading the kill switches, and failing closed when they cannot be read.
 *
 * §10: "Generation switch checked at admission and worker submission; delivery
 * switch at signed URL issuance. Fail closed if DB/control unavailable."
 *
 * ### Fail closed is the whole design, and it is backwards from a feature flag
 *
 * A feature flag that cannot be read falls back to "off" for the *feature*,
 * which usually means the product keeps working without it. These are the
 * opposite: unreadable means **refuse**. No row, a dropped connection, a
 * malformed row — all of them stop generation and stop issuing new URLs.
 *
 * That has a cost worth naming: a database outage makes the product refuse work
 * it could have afforded, and makes recordings temporarily unplayable because no
 * new URL can be signed. The alternative is a product that keeps spending money
 * while nobody can see whether it should, and §10 chooses the first without
 * ambiguity. The migration seeds the row with both switches on, so the closed
 * state is reached by something going wrong rather than by default.
 *
 * ### What a switch cannot do
 *
 * Revoke. A provider call already made will be billed whatever this says, and a
 * signed URL stays valid until it expires — §10 is explicit that "existing
 * provider work and issued URLs may continue". The switches stop new
 * commitments; the runbook's other levers (deny the IAM action, stop the event
 * mapping) are what stop work already moving.
 */

export type RuntimeControls = {
  readonly generationEnabled: boolean;
  readonly deliveryEnabled: boolean;
};

/** What an unreadable configuration means. Never a default for a working one. */
const CLOSED: RuntimeControls = {
  generationEnabled: false,
  deliveryEnabled: false,
};

const SINGLETON = "singleton";

/**
 * The switches, inside a transaction that is about to spend something.
 *
 * Takes the transaction client so admission reads them under the same locks and
 * in the same commit boundary as the reservation it is about to take. A read
 * outside the transaction could see a switch that was flipped off before the
 * money was committed.
 */
export const readControls = async (
  tx: Prisma.TransactionClient,
): Promise<RuntimeControls> => {
  try {
    const row = await tx.runtimeControls.findUnique({
      where: { id: SINGLETON },
      select: { generationEnabled: true, deliveryEnabled: true },
    });
    // A missing row is not "no configuration, carry on" — it is a database that
    // cannot tell us whether we are allowed to spend money.
    return row ?? CLOSED;
  } catch {
    // Deliberately swallowed and converted, not rethrown. A 500 from a failed
    // control read is indistinguishable to a caller from any other fault, and
    // the refusal this produces carries the one code — GENERATION_DISABLED or
    // DELIVERY_DISABLED — that tells an operator where to look.
    return CLOSED;
  }
};

/**
 * The switches outside a transaction, for callers that only gate on them.
 *
 * The worker's recheck immediately before a provider call, and signed URL
 * issuance. Neither is spending inside a transaction; both must still refuse
 * when the answer cannot be had.
 */
export const reportControls = (): Promise<RuntimeControls> =>
  readControls(prisma);
