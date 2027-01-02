# ReadAlong Studio

Turn text into speech, then read along with it. Paste an article or import a
`.txt`/`.md` file, pick a voice, and the app synthesizes audio together with
word- and sentence-level timing. The reader plays that audio while highlighting
the word being spoken, seeks to any word you click, and follows along until you
scroll or select text yourself.

**Status: phase 2, milestone M06 of 12 complete.** Nothing is deployed and no
AWS resource exists. There are two ways to run it, and they are genuinely
different products underneath — see below.

## Two modes

|              | `pnpm dev`                        | `pnpm dev:real` + `pnpm worker`      |
| ------------ | --------------------------------- | ------------------------------------ |
| Port         | 3043                              | 3044                                 |
| API          | a service worker in your browser  | Next.js route handlers               |
| Data         | `localStorage`, seeded fixtures   | PostgreSQL via Prisma                |
| Audio        | one committed fixture recording   | macOS `say`, synthesized per request |
| Sign-in      | a screen that hands out a session | none yet — see below                 |
| Needs `.env` | no                                | yes                                  |

The mock mode is the approved phase-1 prototype and still the one the 145
end-to-end tests drive. The real mode is what phase 2 built.

## Quick start — mock mode

```bash
corepack enable
pnpm install
pnpm dev          # http://localhost:3043
```

No `.env` file is needed.

## Quick start — real mode

Everything below runs locally. **No AWS account, credentials or deployment is
involved at any point.**

### 1. Prerequisites

- **Node 24** and pnpm via `corepack enable`.
- **macOS**, for the worker only. It synthesizes with `say` and encodes with
  `afconvert`; on any other platform the worker refuses to start rather than
  inventing timings. The rest of the app runs anywhere.
- A **PostgreSQL** database. This workspace shares one Supabase project with a
  schema per app, so the connection strings come from there.

### 2. Configure

```bash
cp .env.example .env
```

Then fill in six things. `.env.example` explains each in full; the short
version:

| Variable           | What it is                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`     | Runtime connection. The **transaction** pooler, port 6543.                                             |
| `DIRECT_URL`       | Migrations only. The **session** pooler, port 5432, and it must carry `?schema=text_to_speech_studio`. |
| `ASSET_ROOT`       | Absolute path where generated audio is written. `.assets/` in the repo is gitignored and fine.         |
| `ASSET_URL_SECRET` | Signs the reader's asset URLs. 32+ characters: `openssl rand -base64 48`.                              |
| Clerk's two keys   | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`. Hard preconditions — see below.            |

Nothing AWS is needed locally: no bucket, no queue, no credentials. Leaving
`ASSET_BUCKET` and `GENERATION_QUEUE_URL` unset is a complete configuration, not
a half-finished one — assets go to `ASSET_ROOT` and the worker polls instead of
waiting for a message.

Three of those have sharp edges worth knowing before you debug them:

- **`ASSET_ROOT` must be absolute.** The worker and `next dev` start from
  different working directories, so a relative path makes the worker write files
  the reader cannot find — and both halves look fine in isolation.
- **`DATABASE_URL` must not carry `?schema=`.** Prisma treats it as the default
  schema and emits unqualified SQL, which then fails with `relation "…" does not
exist`. The schema belongs on `DIRECT_URL`.
- **`clerk env pull` gets both of its variables wrong for this project.** It
  writes to `.env.local`, which nothing here loads — `next.config.ts` loads the
  root `.env` explicitly and the Prisma CLI ignores `.env.local` entirely — and
  it names the publishable key without the `NEXT_PUBLIC_` prefix that
  `@clerk/nextjs` actually reads. Move both lines into `.env` and add the prefix,
  or the app fails at request time with "missing publishable key" while the file
  sits there looking correct.

### 3. Migrate

```bash
pnpm db:migrate   # prisma migrate deploy
```

There is nothing to seed. Accounts are created the first time a Clerk subject is
seen, and `pnpm db:seed` is gone with the mock identities it used to insert.

### 4. Run

Two processes, in two terminals:

```bash
pnpm dev:real     # http://localhost:3044
pnpm worker       # claims stages and synthesizes them
```

The worker prints `[worker] ready, engine macos-say` when it can run. If it
refuses to start, it says which binary is missing.

### 5. Sign in, and allowlist yourself

Open <http://localhost:3044/sign-in> and sign in with Clerk. You will land on
**Access denied**, and that is correct rather than broken: signing in creates the
account row and nothing admits it.

**Why there is an allowlist at all.** Generating speech costs real money and the
`$4`/month ceiling is shared across every account, not per account — so without
one, anyone with a Google account could spend the month's allowance in minutes
and the first you would hear of it is a budget email a day later. The public
demos need no account, so a visitor is not shut out of the product.

Admit yourself by hand, which is the only way:

```sql
UPDATE text_to_speech_studio.users
   SET allowlisted = TRUE WHERE email = '<your address>';
```

Authentication and admission are deliberately different states (D009), which is
why `WorkspaceGate` has a screen for "signed in, not admitted" and why the column
defaults to `FALSE`.

### What to expect

Generation is **slow and sounds clipped**, deliberately. Each word is synthesized
on its own so that every timing is measured from the audio rather than estimated
— roughly **one second per word, per stage**, and audio and timings are two
separate stages. A 280-word document takes about seven minutes. M10 replaces this
with AWS Polly.

## Commands

Run from the repository root.

| Command              | What it does                                         |
| -------------------- | ---------------------------------------------------- |
| `pnpm dev`           | Mock mode, port 3043                                 |
| `pnpm dev:real`      | Real mode, port 3044                                 |
| `pnpm worker`        | The generation worker (macOS only)                   |
| `pnpm db:migrate`    | Apply migrations                                     |
| `pnpm test`          | Vitest, no database needed                           |
| `pnpm verify:db`     | The checks that need the database                    |
| `pnpm test:e2e`      | Playwright, against a production build in mock mode  |
| `pnpm test:e2e:real` | One journey against a real build, database and `say` |
| `pnpm check`         | typecheck, lint, format, test, build                 |

**Do not run `pnpm verify:db` or `pnpm test:e2e:real` while the worker is
running.** The worker claims pending stages globally, so it takes the stages they
create and both sides fail for reasons that look unrelated. Both refuse to start
if they detect one, and tell you to `pkill -f scripts/worker.ts`.

`pnpm test:e2e:real` is the only suite that drives a real browser against the
real backend — a production build with no mock compiled in, the shared database,
and macOS `say` doing the synthesis. It needs the same environment variables
as `pnpm dev:real`, takes about forty seconds, and creates and deletes one
document called `E2E journey <timestamp>`. It is not part of `pnpm check`: a mock
build and a real build are different artefacts, so the two Playwright suites
cannot run at once.

## The mock API is a security boundary, not a convenience

Phase 1 ships a sign-in screen that hands an allowlisted session to whoever
clicks a button. That is correct for a local prototype and dangerous anywhere
reachable, because the allowlist is the only thing standing between a visitor and
a paid synthesis call.

So the mock is **compiled in only when `NEXT_PUBLIC_MOCK_API=enabled` is set at
build time.** `pnpm dev` sets it and the Playwright web server sets it; a plain
`pnpm build` does not. A deployment nobody deliberately configured as a prototype
therefore ships no mock API, no identities, and no mock sign-in.

`apps/web/src/mocks/enabled.ts` has the full reasoning, including why this is not
keyed off `NODE_ENV`.

## Infrastructure

Four stacks, synthesised and asserted, **never deployed**:
`ReadalongStudio-Storage` (the private asset bucket), `-Processing` (the
generation queue and its dead-letter queue), `-Iam` (one policy document per
component) and `-Cost` (a $10 monthly budget, a one-cent zero-spend tripwire and
a cost anomaly monitor). Lambda, SNS and EventBridge arrive at M09 with handlers
that exist.

```bash
pnpm cdk:synth   -c webOrigin=https://your-domain.example   -c alertEmail=you@example.com
```

Neither has **a default**, and synth refuses without both. A placeholder origin
or address in a template somebody approves is a wrong value that reads as a
considered one — and this repository is public, so an address baked in here
would be published.

`-Cost` belongs to the account rather than to the application, and **deploys to
`us-east-1`**: Budgets and Cost Explorer are global services. It is also the
stack that can do the least — Budgets evaluates about three times a day over cost
data that lags up to a day, so a runaway can spend for twenty-four hours before
the email lands. The kill switches below are the brake.

Resources carry `readalong-studio` as a prefix so one AWS account can hold
several projects, and the same name as a `Project` tag — naming splits resources
in a console, only tags split a bill. The asset bucket deliberately has **no
name**: CloudFormation generates one from the stack name, which supplies the
prefix and global uniqueness without an account id and without a lookup.

`test/offline.test.ts` proves synth contacts nothing: it runs the real CLI with
every AWS variable stripped and `HOME` pointed at an empty directory, then
asserts that **`cdk.context.json` was not written** — CDK writes that file to
cache environment lookups, so its absence is the evidence.

## Kill switches

Two rows-level switches stop the product committing anything, without a deploy:

```sql
UPDATE text_to_speech_studio.runtime_controls
   SET generation_enabled = FALSE WHERE id = 'singleton';
```

The operational version of this — what to do when a cost alert arrives, in the
order urgency demands — is a runbook the operator keeps with the design notes
rather than here, because it names their account and address. It has not been run
against a real account.

`generation_enabled` is checked at admission and again immediately before the
provider call; `delivery_enabled` is checked when an asset URL is issued. **Reads
fail closed** — a missing or unreadable row refuses both. Neither switch revokes:
a provider call already made will be billed, and an issued URL stays valid until
it expires.

## External requests

Phase 1 made **none**, and `tests/e2e/offline-runtime.spec.ts` still proves it:
it walks every route with cross-origin traffic blocked and fails if anything
reaches for a font.

Phase 2 makes exactly one kind, and it is worth stating plainly rather than
leaving "no external calls" to be read as literally true: **the database is
Supabase, over the network.** The plan called for PostgreSQL in Docker; Docker is
not installed on the development machine, and the deviation is recorded in the
decision log. No AWS service is contacted, no AWS credentials are read, and
nothing is deployed.

## Phases

| Phase | Milestones | What exists                                                 |
| ----- | ---------- | ----------------------------------------------------------- |
| 1     | M01–M04    | Complete interactive UX on mock APIs                        |
| 2     | M05–M07    | PostgreSQL, real route handlers, a local worker. **← here** |
| 3     | M08–M10    | Authorized cloud integration, bounded live synthesis tests  |
| 4     | M11–M12    | CI/CD and the first production release                      |

Each phase ends at an approval gate. Gate 2 reviews the deployment diff and cost
estimates **before any AWS resource is created**.

## Layout

```text
apps/web/            Next.js App Router application
  src/app/api/v1/    route handlers — the real API
  src/features/      feature-scoped UI
  src/mocks/         MSW handlers and the account-scoped local store
  tests/e2e/         Playwright
packages/shared/     browser-safe contracts, domain vocabulary and limits
packages/server/     Prisma, repositories, the worker, storage and signing
  prisma/            schema and hand-qualified migrations
  scripts/           the worker entry point and the *.check.ts database suites
```

```text
infrastructure/cdk/  CloudFormation templates. Synth only — nothing is deployed.
  lib/               one file per stack, plus naming
  test/              template assertions, and proof that synth touches no account
```

Two rules hold the package boundary: the browser imports `shared` only, and
`shared` never imports anything above it. `packages/server` may import `shared`,
never the reverse — and `shared` carries neither DOM nor Node types, which is why
its relative imports all end in `.ts`: plain Node, which the worker is, does not
guess extensions.

## Stack

Next.js App Router, React, TypeScript, Tailwind v4, shadcn/ui, TanStack Query,
Zod, Prisma with Supabase PostgreSQL, MSW, Vitest, Playwright, pnpm workspaces.
Phase 3 adds Clerk, and AWS Polly, S3, SQS, Lambda and SNS under CDK.

AWS Polly is the deliberate deviation from a simpler text-to-speech provider: its
speech marks are the only word-level timing source, and word-level timing is the
product.

## Design documents

The architecture, decision record, feature designs, user flows and delivery plan
are kept outside this repository and are not published. Code comments cite
accepted decisions by number, so a `D0NN` reference points at that record rather
than at anything in this tree.
