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
export const STORE_VERSION = "v2";
// v1 → v2 at M02 slice 5: records gained a `versions` collection and a `texts`
// collection. Because seeding is guarded by a per-owner sentinel, a browser
// holding v1 records would never have received either — the document page would
// have shown "No recordings yet" while the library row advertised two, and both
// delete endpoints would have answered NOT_FOUND for recordings the library
// listed. Bumping the version discards the old records and re-seeds, which is
// exactly what the version in the key is for.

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
