import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { Providers } from "@/components/providers";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Text To Speech Studio",
    template: "%s · Text To Speech Studio",
  },
  description:
    "Turn text into speech and read along with it — word and sentence highlighting, click any word to seek.",
};

export const viewport: Viewport = {
  // The reader's player sits against the bottom edge on phones and has to clear
  // the home indicator, which needs the viewport to extend into the safe area.
  // D027 and ARCHITECTURE.md §5.
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    // `suppressHydrationWarning` is required by next-themes: it writes the
    // theme class onto <html> before React hydrates, which is a deliberate
    // mismatch and the only way to avoid a flash of the wrong theme.
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${GeistSans.variable} ${GeistMono.variable} font-sans antialiased`}
      >
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
