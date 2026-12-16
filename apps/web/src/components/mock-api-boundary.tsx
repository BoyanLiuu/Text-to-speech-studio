"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";

/**
 * Wrap the parts of the app that cannot function without the mock API.
 *
 * **Not the root.** This used to sit in `providers.tsx`, wrapping every page
 * from the root layout, which meant the fail-closed mock guard took the public
 * surface down with it: in any build without `NEXT_PUBLIC_MOCK_API=enabled` —
 * including the documented `pnpm build && pnpm start` — the landing page and
 * the demos rendered "This build has no backend" instead of their content.
 * Those routes make no API call at all, and D025 is explicit that the demos
 * need no account. Root placement also cost the public pages their
 * server-rendered HTML, because the gate is `ssr: false`.
 *
 * So it goes around the private route groups and the sign-in screen, and
 * nowhere else. A route that needs no API gets no gate.
 *
 * `dynamic(..., { ssr: false })` is required and must stay: `msw` declares
 * `"node": null` for its `./browser` export, so the gate's module cannot be
 * resolved in the server-rendering graph at all. A static import fails
 * `pnpm build`. This file is the client boundary that lets a Server Component
 * layout use it.
 */
const MockApiGate = dynamic(() => import("./mock-api-gate"), { ssr: false });

export const MockApiBoundary = ({ children }: { children: ReactNode }) => (
  <MockApiGate>{children}</MockApiGate>
);
