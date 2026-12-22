/**
 * The only path from application code to the database.
 *
 * `packages/shared` is browser-safe and imports nothing above it; this package
 * is the opposite and must never be imported from a client component. The
 * boundary is enforced by where things are exported from, not by memory:
 * anything reachable from here reaches Postgres.
 */
export { prisma } from "./client.ts";
