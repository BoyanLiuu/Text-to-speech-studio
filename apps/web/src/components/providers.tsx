"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { Toaster } from "@/components/ui/sonner";
import { useState, type ReactNode } from "react";
import { ApiRequestError } from "@/lib/api-client";

/**
 * One `QueryClient` per app load, created lazily so it is not rebuilt on every
 * render.
 *
 * The retry policy is the part worth reading. The server states whether an
 * error is retryable (`ApiError.retryable`) and we obey that rather than
 * retrying everything a few times: retrying a quota rejection or an
 * authorization failure only wastes the user's time, and silently retrying a
 * paid operation is precisely what this product must never do by accident. A
 * contract violation is a bug in our own code, so it is never retried at all —
 * retrying it would hide it.
 */
const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: true,
        retry: (failureCount, error) =>
          error instanceof ApiRequestError
            ? error.retryable && failureCount < 2
            : false,
      },
      mutations: { retry: false },
    },
  });

export const Providers = ({ children }: { children: ReactNode }) => {
  const [queryClient] = useState(createQueryClient);

  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      {/*
        No mock gate here. It wraps only the surfaces that cannot work without
        the mock API — see `mock-api-boundary.tsx`. The query client is
        harmless at the root: it opens no connection and issues no request
        until a component asks.
      */}
      <QueryClientProvider client={queryClient}>
        {children}
        {/*
          At the root, so a toast raised on one page survives the navigation it
          triggers — the generate confirmation offers "Watch it", and a Toaster
          mounted inside the page would unmount with it.
        */}
        <Toaster />
      </QueryClientProvider>
    </ThemeProvider>
  );
};
