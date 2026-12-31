import { voiceCatalogSchema } from "@readalong/shared/contracts";
import {
  catalogLanguages,
  needsProviderVerification,
  voicesFor,
} from "@readalong/shared/voices";
import { apiOk } from "@readalong/server/http";
import { authorized } from "@/lib/http/authorized";

/**
 * The voice catalog — the first real route, and deliberately the simplest.
 *
 * It issues no query of its own: the catalog is static data in
 * `packages/shared`, the same data the mock serves. What it does need is
 * everything *around* a route — the identity check, the error shape, the
 * contract parsed on the way out — so it is where that machinery gets proven
 * before a query is involved.
 *
 * It does still reach the database, through `authorized` resolving the caller,
 * and "needs no database at all" is how the first version of this comment put
 * it. That was wrong in a way worth keeping a note of: `database/env.ts` throws
 * at *import* when DATABASE_URL is missing, so a misconfigured deploy fails at
 * module load and answers a 500 HTML page rather than the JSON envelope the
 * client parses — which the browser then reports as `ApiContractError`,
 * pointing at the reader instead of at the configuration.
 *
 * `previewUrl` is null for every voice in phase 1. D004 asks for pre-recorded
 * samples and none exist, because Gate 1 forbids calling Polly; a locally
 * generated stand-in would misrepresent the voice being chosen.
 */
export const GET = authorized(async (_user, request) => {
  const language = new URL(request.url).searchParams.get("language");

  return apiOk(voiceCatalogSchema, {
    voices: voicesFor(language ?? undefined).map((voice) => ({
      ...voice,
      previewUrl: null,
    })),
    languages: catalogLanguages(),
    needsProviderVerification,
  });
});
