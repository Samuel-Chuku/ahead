"use client";

import "@rainbow-me/rainbowkit/styles.css";
import { RainbowKitProvider, lightTheme, type Theme } from "@rainbow-me/rainbowkit";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { NetworkProvider, useNetwork } from "@/lib/network";
import { wagmiConfig } from "@/lib/wagmi";

/**
 * RainbowKit's modal mapped onto the Ahead tokens. One object covers both modes, because the
 * variables carry light-dark(). No shadows and no blur.
 */
const base = lightTheme();
const theme: Theme = {
  ...base,
  // Every colour, written out (no ...base.colors) so a RainbowKit upgrade that adds one fails the typecheck.
  colors: {
    accentColor: "var(--ah-slab)",
    accentColorForeground: "var(--ah-on-slab)",
    actionButtonBorder: "var(--ah-ink)",
    actionButtonBorderMobile: "var(--ah-ink)",
    actionButtonSecondaryBackground: "var(--ah-sunk)",
    closeButton: "var(--ah-ink)",
    closeButtonBackground: "var(--ah-sunk)",
    connectButtonBackground: "var(--ah-surface)",
    connectButtonBackgroundError: "var(--ah-sunk)",
    connectButtonInnerBackground: "var(--ah-sunk)",
    connectButtonText: "var(--ah-ink)",
    connectButtonTextError: "var(--ah-ink)",
    connectionIndicator: "var(--ah-ink)",
    downloadBottomCardBackground: "var(--ah-surface)",
    downloadTopCardBackground: "var(--ah-sunk)",
    error: "var(--ah-ink)",
    generalBorder: "var(--ah-ink)",
    generalBorderDim: "var(--ah-line)",
    menuItemBackground: "var(--ah-sunk)",
    modalBackdrop: "color-mix(in srgb, var(--ah-ground) 80%, transparent)",
    modalBackground: "var(--ah-surface)",
    modalBorder: "var(--ah-ink)",
    modalText: "var(--ah-ink)",
    modalTextDim: "var(--ah-ink-3)",
    modalTextSecondary: "var(--ah-ink-2)",
    profileAction: "var(--ah-surface)",
    profileActionHover: "var(--ah-sunk)",
    profileForeground: "var(--ah-sunk)",
    selectedOptionBorder: "var(--ah-ink)",
    standby: "var(--ah-ink-2)",
  },
  radii: { ...base.radii, modal: "20px", modalMobile: "20px", menuButton: "8px", actionButton: "8px", connectButton: "8px" },
  shadows: { connectButton: "none", dialog: "none", profileDetailsAction: "none", selectedOption: "none", selectedWallet: "none", walletLogo: "none" },
  fonts: { body: "var(--ah-font-sans)" },
  blurs: { modalOverlay: "none" },
};

/** Connect the wallet straight to the network picked in the header, not always the first one. */
function RainbowKit({ children }: { children: ReactNode }) {
  const { net } = useNetwork();
  return (
    <RainbowKitProvider initialChain={net.chain} locale="en-US" theme={theme} appInfo={{ appName: "Ahead" }}>
      {children}
    </RainbowKitProvider>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <NetworkProvider>
          <RainbowKit>{children}</RainbowKit>
        </NetworkProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
