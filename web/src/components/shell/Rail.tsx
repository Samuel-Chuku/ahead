"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ConnectControl } from "./ConnectControl";
import s from "./Shell.module.css";
import { ThemeSwitch } from "./ThemeSwitch";
import { ExternalGlyph } from "@/components/ahead/glyphs";
import { FAUCET_URL } from "@/lib/tx";

/**
 * The five destinations. A page joins the rail when it exists: `ready` flips as each one is built, so the
 * rail never links to a 404.
 */
const NAV = [
  { href: "/shop", label: "Buy", ready: true },
  { href: "/sell", label: "Sell", ready: true },
  { href: "/merchants", label: "Shops", ready: true },
  { href: "/lend", label: "Lend", ready: true },
  { href: "/agent", label: "Agent", ready: true },
  { href: "/simulator", label: "Sim", ready: true },
] as const;

/**
 * The app frame's navigation: a rail on the left from 960px, a top bar under it. Active is an inversion
 * inside the rail, never lime.
 */
export function Rail() {
  const pathname = usePathname();
  const items = NAV.filter((n) => n.ready);
  const nav = (cls: string) => (
    <nav aria-label="Main" className={cls}>
      {items.map((n) => (
        <Link key={n.href} href={n.href} className={s.navItem} aria-current={pathname.startsWith(n.href) ? "page" : undefined}>
          {n.label}
        </Link>
      ))}
    </nav>
  );

  return (
    <>
      <aside className={s.rail}>
        <Link href="/" className={s.wordmark} aria-label="Ahead, home">
          <span aria-hidden="true">Ahead</span>
        </Link>
        {nav(s.railNav)}
        <div className={s.spacer} />
        <a href={FAUCET_URL} target="_blank" rel="noreferrer" className={`${s.navItem} ${s.faucet}`} title="Free tQDAY and tUSD8 from QDay's testnet faucet">
          <span>Faucet</span>
          <ExternalGlyph />
          <span className="ah-sr">(opens in a new tab)</span>
        </a>
        <ThemeSwitch className={s.theme} />
        <ConnectControl placement="rail" />
      </aside>

      <header className={s.bar}>
        <Link href="/" className={s.barWordmark}>
          Ahead
        </Link>
        {nav(s.barNav)}
        <ThemeSwitch className={s.barTheme} />
      </header>
      <div className={s.barConnect}>
        <a href={FAUCET_URL} target="_blank" rel="noreferrer" className={s.barFaucet}>
          Get test tokens <ExternalGlyph />
          <span className="ah-sr">(opens in a new tab)</span>
        </a>
        <ConnectControl placement="bar" />
      </div>
    </>
  );
}
