import { z } from "zod";

/**
 * The connection string, read once and validated.
 *
 * Parsed rather than read, for the same reason every other external payload in
 * this project is parsed: `process.env.DATABASE_URL` is typed `string |
 * undefined` and nothing else about it is known. A missing value asserted with
 * `!` fails later, inside `pg`, as a connection error — which looks exactly like
 * a network problem and sends you to the firewall instead of to the `.env`.
 */

// This module reads `process.env` and does not fill it. Loading the `.env` file
// belongs to whoever starts the process — `next.config.ts` for the web app,
// `prisma.config.ts` for migrations, `vitest.database.config.ts` for the
// database checks — and not to a library somewhere down the import graph.
//
// The first version did call `dotenv` here, resolving the repository root as
// `new URL("../../../../.env", import.meta.url)`. That is right for a plain
// Node process and wrong for the one consumer this package exists to serve: a
// bundler rewrites `import.meta.url` to the emitted chunk's location, so inside
// Next the four `../` would have climbed out of `apps/web/.next/server/...` and
// landed somewhere that is not the repository root — producing "DATABASE_URL is
// not usable" on a machine where `.env` was sitting there correctly filled in.

const environmentSchema = z.object({
  /**
   * The runtime connection, used through the `PrismaPg` driver adapter.
   *
   * No `?schema=` on this one, deliberately: Prisma would take it as the default
   * schema and emit unqualified SQL, which then resolves against `pg`'s real
   * `search_path` and fails with `relation "..." does not exist`. The generated
   * client qualifies every table itself because the schema is declared in the
   * datasource block.
   */
  DATABASE_URL: z
    .string()
    .min(1)
    .refine((value) => !value.includes("schema="), {
      message:
        "DATABASE_URL must not carry ?schema= — Prisma treats it as the default schema and emits unqualified SQL. The schema belongs on DIRECT_URL, for the migration ledger.",
    }),

  /**
   * How many connections this process may hold.
   *
   * It matters more here than it looks: every app in this workspace draws on
   * ONE Supabase project, whose session pooler allows fifteen clients in total.
   * A process that helps itself to all of them does not fail — it takes the
   * allowance away from whatever else is running, and the error surfaces over
   * there as `EMAXCONNSESSION`, reading like a connection leak in innocent code.
   *
   * The empty string is treated as absent, and the `.default` sits INSIDE the
   * pipe because that is the only place it fires. Wrapped around the outside it
   * applies to the *input*, which for `DATABASE_POOL_MAX=` is `""` and not
   * `undefined` — so the default was skipped, preprocess handed `undefined` to
   * `z.coerce.number()`, and the result was `NaN`. The first attempt at this fix
   * moved the error text from "expected positive" to "received NaN" and changed
   * nothing else, while the comment above it claimed the case now fell back
   * to 5.
   */
  DATABASE_POOL_MAX: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().positive().max(15).default(5),
  ),
});

const parsed = environmentSchema.safeParse(process.env);

if (!parsed.success) {
  // Thrown at import, not returned. A half-configured database is refused
  // rather than partially honoured: the alternative is an app that starts,
  // serves pages, and fails on the first query with a message about sockets.
  throw new Error(
    `Database environment is not usable:\n${parsed.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n")}`,
  );
}

export const databaseEnv = parsed.data;
