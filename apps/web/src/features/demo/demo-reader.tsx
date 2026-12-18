"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { ReaderView } from "@/features/reader/reader-view";

/**
 * The public reader.
 *
 * It needs its own `QueryClientProvider` because the app-wide one lives inside
 * the workspace providers, behind the mock-API gate and the access check —
 * neither of which a public page may be made to depend on. D025: the surface
 * anyone can reach must not be wired to the surface that costs money.
 *
 * The client is held in state rather than created at module scope so that two
 * tabs do not share a cache through a module singleton, which is the standard
 * pitfall with this library in a server-rendered app.
 */
export const DemoReader = ({ demoId }: { demoId: string }) => {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Nothing here changes: the files shipped with the build. Refetching
            // on focus would re-download the marks for no reason.
            staleTime: Infinity,
            refetchOnWindowFocus: false,
            retry: false,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={client}>
      <ReaderView source={{ kind: "static", demoId }} />
    </QueryClientProvider>
  );
};
