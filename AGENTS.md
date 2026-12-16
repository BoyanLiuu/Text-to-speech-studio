# Working in this repository

Read `README.md` first for what the project is and which phase it is in.

## The one rule that is easy to break by accident

**Phase 1 makes no external runtime requests.** Not a font, not an image, not an
analytics beacon, not a telemetry ping. `tests/e2e/offline-runtime.spec.ts`
blocks all cross-origin traffic at the network layer and walks every route; it
is the phase gate, not a style preference.

Practical consequences:

- Fonts are self-hosted via the `geist` package. Never `next/font/google`.
- No remote images, and no `<img>` pointing anywhere but this origin.
- Large fixture assets (audio, speech marks) go in `apps/web/public/`, never in
  the browser's local storage.

## The mock API

Everything under `apps/web/src/mocks/` disappears at M05, when real route
handlers replace it. Until then it is the only implementation of `/api/v1`, and
it is held to the same contracts the real one will be — every handler parses its
response through the shared Zod schema before returning it.

Three things it must never do, each from `FEATURE_ARCHITECTURE.md` §1:

1. **Never fabricate progress.** A provider task reports none, so neither does
   the UI. Stages and timestamps, never a percentage or an ETA.
2. **Never attach mismatching audio to arbitrary text.** Real playback is
   demonstrated with known matching fixtures. Simulated generation is labelled
   as simulated.
3. **Never infer authorization.** Every handler calls `authorize()`, and an
   authenticated-but-not-allowlisted caller gets 403, not a workspace.

`src/mocks/enabled.ts` is a security control. Do not weaken it, and do not key
it off `NODE_ENV` — the reasoning is in the file, and the short version is that
`next start` runs with `NODE_ENV=production` and the check failed open exactly
where it mattered.

## Conventions

- Server Components by default; `"use client"` only where a hook or browser API
  demands it.
- Tailwind v4, CSS-first config in `globals.css`. No `tailwind.config.js`.
- Standard shadcn/ui, used as installed. The visual design is deliberately stock
  (D026) — there is no bespoke design system here, and `src/components/ui/` is
  not restyled.
- Parse external payloads with Zod at the boundary. Never cast.
- TypeScript strict. No `any` without a comment saying why.
- Arrow functions, except where Next's file conventions require
  `export default function`.

## Tests

A test names the bug it catches, in a comment, or it does not belong here. Test
count is not coverage.

The suites split by what they can actually prove:

- **Vitest** — the mock store's account scoping, versioning and storage
  fallbacks; the enable guard; pure functions.
- **Playwright** — the offline guarantee, that the mock serves before the first
  component asks (`response.fromServiceWorker()`, not the status code), and that
  identities are isolated end to end.

`pnpm test:e2e` always rebuilds. A stale server is built from different sources
and silently invalidates every assertion.

## Before finishing a piece of work

`pnpm check` must be green, and `pnpm test:e2e` must pass if anything touched a
route, the shell, or the mock layer. Then review the change — a green suite is
not evidence the code is right.

## Commits

Conventional Commits, capitalized imperative subject, no scope by default, body
wrapped at 72 characters explaining what and why. **Never commit or push without
being asked**; one approval covers one commit, not the push that follows it.
