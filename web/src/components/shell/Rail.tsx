"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ConnectControl } from "./ConnectControl";
import s from "./Shell.module.css";
import { ThemeSwitch } from "./ThemeSwitch";

/**
 * The four destinations. A page joins the rail when it exists: `ready` flips as each one is built, so the
 * rail never links to a 404.
 */
const NAV = [
  { href: "/shop", label: "Shop", ready: false },
  { href: "/sell", label: "Sell", ready: false },
  { href: "/lend", label: "Lend", ready: false },
  { href: "/agent", label: "Agent", ready: false },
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
        <ThemeSwitch className={s.theme} />
        <ConnectControl placement="rail" />
      </aside>

      <header className={s.bar}>
        <Link href="/" className={s.barWordmark}>
          Ahead
        </Link>
        {nav(s.barNav)}
        <ThemeSwitch className={s.barTheme} compact />
      </header>
      <div className={s.barConnect}>
        <ConnectControl placement="bar" />
      </div>
    </>
  );
}
