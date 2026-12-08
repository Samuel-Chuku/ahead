import type { ReactNode } from "react";
import { FAUCET_URL } from "@/lib/tx";
import { ExternalGlyph } from "./glyphs";
import s from "./FaucetLink.module.css";

/** QDay's testnet faucet, opening in a new tab: where free tQDAY (gas) and tUSD8 come from. */
export function FaucetLink({ children = "QDay faucet", className }: { children?: ReactNode; className?: string }) {
  return (
    <a className={`${s.link} ${className ?? ""}`} href={FAUCET_URL} target="_blank" rel="noreferrer">
      {children}
      <ExternalGlyph />
      <span className="ah-sr">(opens in a new tab)</span>
    </a>
  );
}

/** Errors that come down to missing gas or tokens get the faucet link after them. */
export const needsFaucet = (message: string) => /tQDAY|tUSD8|faucet|insufficient/i.test(message);
