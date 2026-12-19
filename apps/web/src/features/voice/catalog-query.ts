import {
  voiceCatalogSchema,
  type VoiceCatalog,
} from "@readalong/shared/contracts";
import { type UseQueryOptions } from "@tanstack/react-query";
import { apiGet } from "@/lib/api-client";

/**
 * The voice catalog for one language filter.
 *
 * Shared rather than written out per screen, so that two components asking for
 * the same catalog produce the *same* query key and TanStack answers the second
 * from the cache instead of making a second request. The generate panel and the
 * voice picker sit side by side and both need it — the picker to list voices,
 * the panel to name the chosen one on its button.
 *
 * The catalog is effectively static: ARCHITECTURE §8 says to cache voice
 * metadata, and it does not change between page views.
 */
export const voiceCatalogQuery = (
  language: string | undefined,
): UseQueryOptions<VoiceCatalog> & { queryKey: readonly unknown[] } => ({
  queryKey: ["voices", language ?? "all"],
  queryFn: ({ signal }) =>
    apiGet(
      `/api/v1/voices${language === undefined ? "" : `?language=${encodeURIComponent(language)}`}`,
      voiceCatalogSchema,
      { signal },
    ),
  staleTime: 60 * 60 * 1000,
});
