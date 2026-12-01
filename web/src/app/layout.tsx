import type { Metadata } from "next";
import { Archivo, Martian_Mono } from "next/font/google";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { Header } from "@/components/Header";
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
  title: { default: "Aevum Starter Kit", template: "%s · Aevum Starter Kit" },
  description: "Build and test stablecoin payments on QDay Aevum testnet.",
  icons: { icon: { url: "/brand/favicon.svg", type: "image/svg+xml" } },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${archivo.variable} ${archivoArrows.variable} ${martian.variable}`}>
      <body>
        <Providers>
          <Header />
          {children}
        </Providers>
      </body>
    </html>
  );
}
