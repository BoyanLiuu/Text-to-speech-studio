"use client";

import { useTheme } from "next-themes";
import { Toaster as Sonner, type ToasterProps } from "sonner";

/**
 * Transient confirmations, for things that happened and need no decision.
 *
 * Mounted once at the root. Deliberately NOT a replacement for the inline
 * alerts: a refusal has to stay on screen next to the control that was refused,
 * because the reader has to do something about it, and a message that removes
 * itself after four seconds is the wrong shape for "you cannot afford this".
 * Toasts are for "that worked" — the case where the page itself already shows
 * the new state and the only missing thing is acknowledgement.
 *
 * Themed from `next-themes` rather than left on Sonner's default, which is
 * light: this app has a dark mode and a permanently light toast over a dark page
 * reads as a rendering fault.
 */
export const Toaster = ({ ...props }: ToasterProps) => {
  const { resolvedTheme } = useTheme();

  return (
    <Sonner
      // `resolvedTheme`, not `theme`: the latter is literally "system" when
      // following the OS, and Sonner has no idea what that resolves to.
      theme={(resolvedTheme ?? "light") as ToasterProps["theme"]}
      className="toaster group"
      position="bottom-right"
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
        } as React.CSSProperties
      }
      {...props}
    />
  );
};
