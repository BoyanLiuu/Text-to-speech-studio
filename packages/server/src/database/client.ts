import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.ts";
import { databaseEnv } from "./env.ts";

/**
 * The one Prisma client.
 *
 * Two things here are not stylistic.
 *
 * **The driver adapter.** Prisma 7 takes the runtime connection through
 * `PrismaPg` rather than from the schema, so the connection is `pg`'s. That is
 * why `?pgbouncer=true` on the URL does nothing — it is a Prisma-engine
 * parameter and `pg` ignores it — and why the pool size is set here instead.
 *
 * **The global.** Next.js replaces modules on every hot reload in development,
 * so a plain `new PrismaClient()` makes a new pool every time a file is saved.
 * Fifteen saves exhausts a Supabase project shared with every other app in this
 * workspace, and the symptom arrives as `EMAXCONNSESSION` in a different
 * project. Stashing the instance on `globalThis` outlives the module and is the
 * documented workaround rather than a trick.
 */

const globalForPrisma = globalThis as typeof globalThis & {
  readalongPrisma?: PrismaClient;
};

const createClient = (): PrismaClient =>
  new PrismaClient({
    adapter: new PrismaPg({
      connectionString: databaseEnv.DATABASE_URL,
      max: databaseEnv.DATABASE_POOL_MAX,
    }),
  });

export const prisma: PrismaClient =
  globalForPrisma.readalongPrisma ?? createClient();

// Kept out of production on purpose. There is no hot reload there, so the
// global buys nothing, and a mutable handle on the database client is not
// something to leave lying on `globalThis` in a running service.
if (process.env.NODE_ENV !== "production") {
  globalForPrisma.readalongPrisma = prisma;
}
