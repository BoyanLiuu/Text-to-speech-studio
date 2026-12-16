# ReadAlong Studio

Turn text into speech, then read along with it. Paste an article or import a
`.txt`/`.md` file, pick a voice, and the app synthesizes an MP3 together with
word- and sentence-level timing. The reader plays that audio while highlighting
the word being spoken, seeks to any word you click, and follows along until you
scroll or select text yourself.

**Status: phase 1, milestone M01 of 12.** Nothing is deployed and no external
service is contacted. Every API response is served by a service worker running
in your browser.

## Quick start

```bash
corepack enable
pnpm install
pnpm dev          # http://localhost:3043
```

No `.env` file is needed. See `.env.example` for what arrives in later phases.

## Why there is no backend yet

The build runs in four phases, and the first one delivers the **entire website
as an interactive prototype against a mock API** — no database, no
authentication provider, no cloud. The design is approved against something you
can click before any of it is wired to a service that charges per character.

Phase 1 therefore makes **no external runtime requests at all**:
`tests/e2e/offline-runtime.spec.ts` walks every route with all cross-origin
traffic blocked at the network layer and fails if anything so much as reaches
for a font.

| Phase | Milestones | What exists                                                |
| ----- | ---------- | ---------------------------------------------------------- |
| 1     | M01–M04    | Complete interactive UX on mock APIs. **← here**           |
| 2     | M05–M07    | Local PostgreSQL, real route handlers, a local worker      |
| 3     | M08–M10    | Authorized cloud integration, bounded live synthesis tests |
| 4     | M11–M12    | CI/CD and the first production release                     |

Each phase ends at an approval gate.

## Commands

Run from the repository root.

| Command          | What it does                                                               |
| ---------------- | -------------------------------------------------------------------------- |
| `pnpm dev`       | Development server on port 3043, mock API enabled                          |
| `pnpm build`     | Production build. **Deliberately builds without the mock API** — see below |
| `pnpm typecheck` | `tsc --noEmit` across both packages                                        |
| `pnpm lint`      | ESLint across both packages                                                |
| `pnpm test`      | Vitest unit tests                                                          |
| `pnpm test:e2e`  | Playwright, against a real production build                                |
| `pnpm check`     | Everything above except `test:e2e`, in order                               |

## The mock API is a security boundary, not a convenience

Phase 1 ships a sign-in screen that hands an allowlisted session to whoever
clicks a button. That is correct for a local prototype and dangerous anywhere
reachable, because the allowlist is the only thing standing between a visitor
and a paid synthesis call.

So the mock is **compiled in only when `NEXT_PUBLIC_MOCK_API=enabled` is set at
build time.** `pnpm dev` sets it and the Playwright web server sets it; a plain
`pnpm build` does not. A deployment nobody deliberately configured as a
prototype therefore ships no mock API, no identities, and no way in — it renders
"This build has no backend" and stops.

`apps/web/src/mocks/enabled.ts` has the full reasoning, including why this is
not keyed off `NODE_ENV`.

## Layout

```text
apps/web/            Next.js App Router application
  src/app/           routes — (workspace) and (reader) are route groups, not URL segments
  src/components/    app shell and shadcn/ui primitives
  src/features/      feature-scoped UI
  src/mocks/         MSW handlers, fixtures and the account-scoped local store
  src/lib/           typed API client and formatting
  tests/e2e/         Playwright
packages/shared/     browser-safe contracts, domain vocabulary and limits
```

`packages/server` (M05), `apps/worker` (M06) and `infrastructure/cdk` (M09)
arrive with their milestones. The workspace globs already cover them.

Two rules hold the package boundary: the browser imports `shared` only, and
`shared` never imports anything above it. From M05 the server package may import
`shared`, never the reverse.

## Stack

Next.js App Router, React, TypeScript, Tailwind v4, shadcn/ui, TanStack Query,
Zod, MSW, Vitest, Playwright, pnpm workspaces. Later phases add Prisma with
Supabase PostgreSQL, Clerk, and AWS Polly, S3, SQS, Lambda and SNS under CDK.

AWS Polly is the deliberate deviation from a simpler text-to-speech provider:
its speech marks are the only word-level timing source, and word-level timing is
the product.

## Design documents

The architecture, decision record, feature designs, user flows and delivery plan
are kept outside this repository and are not published. There are fifty accepted
design decisions (D001–D050) behind the choices here; code comments cite them by
number, so a `D0NN` reference in a comment points at that record rather than at
anything in this tree.
