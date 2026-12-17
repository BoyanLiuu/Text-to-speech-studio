/**
 * Every `localStorage` key this app owns, defined once.
 *
 * `store.ts` and `session.ts` both need these, and the E2E suite needs the
 * session key too. It used to be spelled out in each — which is how the session
 * key ended up versioned by the *record* version, and how a test came to
 * hand-copy a string derived from it.
 */

export const KEY_PREFIX = "readalong";

/**
 * Bump when the shape of a persisted *record* changes. There is no migration
 * path on purpose: this is throwaway prototype data, the reset control is
 * first-class, and the whole store is deleted at M05 when PostgreSQL takes
 * over.
 */
export const STORE_VERSION = "v3";
// v1 → v2 at M02 slice 5: records gained a `versions` collection and a `texts`
// collection. Because seeding is guarded by a per-owner sentinel, a browser
// holding v1 records would never have received either — the document page would
// have shown "No recordings yet" while the library row advertised two, and both
// delete endpoints would have answered NOT_FOUND for recordings the library
// listed. Bumping the version discards the old records and re-seeds, which is
// exactly what the version in the key is for.
//
// v2 → v3 at M03 slice 1: the fixtures gained `doc_reading_along`, its version
// record and a seeded `texts` entry — the one recording with real matching
// audio, which is the entire point of the milestone. The same sentinel meant a
// browser holding v2 records would have had a library with no such row and a
// reader that 404s on `ver_reading_along`.
//
// Third time for this class. Adding anything to a guarded seed is a migration,
// and the suite cannot see it, because a fresh browser is the one case that
// works. The question to ask of any change to `seedDocuments`, `seedJobs`,
// `seedVersions` or `seedTexts` is "what does a browser that already ran the
// previous version do".

/** `readalong:v1:user_mock_boyan:documents` */
export const storeKey = (userId: string, collection: string): string =>
  `${KEY_PREFIX}:${STORE_VERSION}:${userId}:${collection}`;

/**
 * The active identity.
 *
 * **Deliberately NOT versioned**, unlike the record keys above. The value is a
 * bare identity key — there is no shape to migrate — so including
 * `STORE_VERSION` bought nothing and cost something real: bumping the record
 * version signed every user out. That is the same "a reset that reads as a
 * crash" outcome the reset was fixed to avoid, reintroduced through the version
 * path instead of the reset path.
 *
 * It also sits outside the account-scoped keys for the obvious reason: it is
 * the value that decides who the account is.
 */
export const SESSION_KEY = `${KEY_PREFIX}:session`;

/**
 * Device preferences — a chosen view mode, later a reader theme and font size.
 *
 * They get their own prefix because they are neither records nor the session,
 * and the record sweep would otherwise eat them: `discardStaleVersions` removes
 * every `readalong:` key not carrying the current record version, so
 * `readalong:library-view` was deleted on every app start and the chosen view
 * silently reverted. Naming it `readalong:v1:…` would have fixed that and
 * created a worse problem — a record-version bump would reset preferences that
 * have no shape to migrate.
 *
 * Unversioned and un-scoped by account on purpose: these describe the device,
 * not the person, so switching identity should not change how the library is
 * laid out.
 */
export const PREFERENCE_PREFIX = `${KEY_PREFIX}:pref:`;

export const preferenceKey = (name: string): string =>
  `${PREFERENCE_PREFIX}${name}`;

/**
 * Where a reader got to, per account and per recording.
 *
 * A third family, because it is none of the other three. It is not a *record*:
 * nothing on a server will ever hold it, §5 says "no cross-device sync", and
 * §7 lists resetting it independently of cloud content. It is not a *device
 * preference* either — two people sharing a laptop have different places in the
 * same recording, so unlike the font size this is scoped by account.
 *
 * Unversioned, and therefore exempt from the record sweep, for the same reason
 * the session key is: a record-version bump must not throw away where someone
 * had got to. The shape is validated on read instead, which is the cost of not
 * versioning it and is cheaper than the alternative. A position pointing at a
 * version that no longer exists is harmless — nothing resolves it.
 */
export const PROGRESS_PREFIX = `${KEY_PREFIX}:progress:`;

export const progressKey = (userId: string, versionId: string): string =>
  `${PROGRESS_PREFIX}${userId}:${versionId}`;
