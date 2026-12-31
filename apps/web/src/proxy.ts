import { clerkMiddleware } from "@clerk/nextjs/server";

/**
 * The one middleware file Next allows, and therefore a composition root.
 *
 * **Named `proxy.ts`, not `middleware.ts`.** Next 16 renamed the convention, and
 * every Clerk quickstart still says the old name. The two differ in the way that
 * decides whether this is possible at all: `middleware.ts` compiles for the Edge
 * runtime, where `node:` imports warn and Postgres is unreachable, while
 * `proxy.ts` defaults to Node.
 *
 * ### What it does and does not do
 *
 * `clerkMiddleware()` attaches the session so that `auth()` works in whatever
 * renders. It protects nothing: **Clerk 7 inverted the default**, so every route
 * is public unless something calls `auth.protect()`. There is no public-route
 * allowlist here to get wrong — and equally, nothing here that shows what is
 * protected.
 *
 * Protection lives where the ownership rules already are: `resolveIdentity`
 * refuses a caller with no account or no allowlist entry, and every repository
 * query carries `where: { ownerId: user.id }`. `identity.check.ts` exercises
 * that by calling the resolver directly rather than by trusting a matcher, and
 * it tests **denial** — a test proving the owner can read their own documents
 * passes equally well with authorization deleted.
 *
 * ### The matcher is broad on purpose
 *
 * `auth()` has no session context on a route this does not run on, and the
 * workspace shell, every `/api/v1` route and the reader all resolve a viewer.
 * Static assets and `_next` are excluded: running auth on a font is latency with
 * no answer attached.
 *
 * ### It throws without keys, and the matcher covers everything
 *
 * `clerkMiddleware()` fails when `CLERK_SECRET_KEY` or
 * `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` is missing, so a deployment without them
 * answers 500 on **every** route — including, when they exist, the scheduled
 * ones, which then stop silently. Unlike a secret-gated endpoint this does not
 * fail closed into something serviceable. Both are hard preconditions and
 * `.env.example` says so.
 */

export const config = {
  matcher: [
    /**
     * Everything except Next's internals and paths ending in a file extension.
     *
     * **Clerk's recommended shape has a second entry, `"/(api|trpc)(.*)"`, and
     * it is deliberately absent.** That entry re-includes every API path,
     * extension or not — which would put this middleware back on
     * `/api/v1/audio-versions/:id/assets/audio.m4a`, the one API route that
     * authenticates by signed URL rather than by session and is requested once
     * per byte range while audio plays. Clerk on every range request is latency
     * for an answer nothing reads.
     *
     * Dropping it costs nothing, because this pattern already matches every
     * other API route: the lookahead only excludes paths that *have* one of
     * these extensions, and `/api/v1/home` has none.
     *
     * `m4a`, `mp3` and `jsonl` are here for that asset route specifically. The
     * rest are the static files a font or stylesheet request would otherwise
     * authenticate on its way to being served.
     */
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|m4a|mp3|jsonl)).*)",
  ],
};

export default clerkMiddleware();
