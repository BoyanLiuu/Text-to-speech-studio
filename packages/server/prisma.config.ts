import { config } from "dotenv";
import { defineConfig } from "prisma/config";

// The repository root, two levels up, not this package.
//
// There is one `.env` for the whole workspace and it lives at the root, because
// the web app, the migrations and M06's worker all need the same two connection
// strings and three copies of a password is three things to rotate. Plain
// `dotenv/config` would read `packages/server/.env`, find nothing, and leave
// `prisma migrate` reporting a missing DIRECT_URL with no hint as to why.
config({ path: new URL("../../.env", import.meta.url) });

/**
 * Where `prisma migrate` gets its connection.
 *
 * Prisma 7 rejects `url` and `directUrl` inside a `datasource` block — both are
 * hard validation errors and `directUrl` was removed outright — so the migrate
 * URL lives here and the runtime URL goes to a driver adapter instead
 * (`src/database/client.ts`).
 *
 * DIRECT_URL is the SESSION pooler. `prisma migrate` cannot run over
 * transaction-mode pooling, which is the entire reason this project carries two
 * connection strings rather than one.
 *
 * `dotenv/config` is imported explicitly and is not boilerplate: the Prisma CLI
 * loads `.env` for the schema, but this file is plain TypeScript and is given no
 * environment of its own.
 */
/**
 * The connection, demanded only by the commands that need one.
 *
 * `env("DIRECT_URL")` from `prisma/config` looks like the obvious call and is a
 * trap: it throws while this module is being evaluated, before Prisma has
 * looked at which command was asked for. So `prisma generate` — which needs no
 * database at all, only the schema — failed outright with
 * `PrismaConfigEnvError` whenever the variable was absent.
 *
 * That turned the root `postinstall` into a broken fresh clone: `.env` is
 * gitignored, so `git clone && pnpm install` had no DIRECT_URL, generate
 * failed, and the install failed with it. The same applied to any deployment
 * that sets only the runtime DATABASE_URL.
 *
 * An empty string is passed instead when the variable is missing, and the
 * refusal is raised here, where it can say which commands actually care.
 */
const migrationUrl = (): string => {
  const url = process.env.DIRECT_URL;
  if (url !== undefined && url !== "") return url;

  // `generate`, `validate` and `format` read the schema and nothing else. Only
  // the commands that open a connection are refused, and they are refused with
  // the reason rather than with a config-loading error.
  const needsConnection = process.argv.some((argument) =>
    ["migrate", "db", "studio"].includes(argument),
  );
  if (needsConnection) {
    throw new Error(
      "DIRECT_URL is not set. Migrations run over the SESSION pooler (port 5432) and cannot use transaction pooling. See .env.example.",
    );
  }
  return "";
};

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: migrationUrl(),
  },
});
