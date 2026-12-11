import type { Metadata } from "next";
import { Archivo, Martian_Mono } from "next/font/google";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { Margin } from "@/components/shell/Margin";
import { Rail } from "@/components/shell/Rail";
import { WalletStrip } from "@/components/shell/WalletStrip";
import shell from "@/components/shell/Shell.module.css";
import { themeBootScript } from "@/components/shell/ThemeSwitch";
import { Providers } from "./providers";
import "./globals.css";

// Variable fonts with the width axis: expanded Archivo for display, semi-condensed Martian Mono for ledger lines.
const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo", display: "swap" });
const martian = Martian_Mono({ subsets: ["latin"], axes: ["wdth"], variable: "--font-martian", display: "swap" });
// Google serves Archivo without its arrows, so → and ← come from this 1.5 KB cut of the same font (both axes,
// OFL, see fonts/Archivo-OFL.txt). Its unicode-range holds only those two, so it changes no other character.
const archivoArrows = localFont({
  src: "./fonts/archivo-arrows.woff2",
  variable: "--font-archivo-arrows",
  weight: "100 900",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "font-stretch", value: "62% 125%" },
    { prop: "unicode-range", value: "U+2190, U+2192" },
  ],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://ahead.samu3l.online"),
  title: { default: "Ahead", template: "%s · Ahead" },
  description: "Working capital for merchants who sell in stablecoins, repaid as a share of each sale.",
  // The preview image itself is app/opengraph-image.png, which Next.js adds to every page.
  openGraph: { siteName: "Ahead", type: "website" },
  twitter: { card: "summary_large_image" },
  icons: { icon: { url: "/brand/favicon.svg", type: "image/svg+xml" } },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // suppressHydrationWarning: the boot script may set data-theme on <html> before React hydrates.
    <html lang="en" className={`${archivo.variable} ${archivoArrows.variable} ${martian.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body>
        <Providers>
          <Rail />
          <Margin />
          <div className={shell.main}>
            <WalletStrip />
            {children}
          </div>
        </Providers>
      </body>
    </html>
  );
}
