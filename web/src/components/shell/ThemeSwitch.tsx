"use client";

import { useEffect, useState } from "react";

export type ThemeChoice = "auto" | "light" | "dark";
export const THEME_KEY = "ahead:theme";
const NEXT: Record<ThemeChoice, ThemeChoice> = { auto: "light", light: "dark", dark: "auto" };

/**
 * Runs in <head> before first paint, so a stored light or dark choice never flashes the OS default first.
 * Kept as a string because it is inlined into the page.
 */
export const themeBootScript = `try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

function read(): ThemeChoice {
  const t = document.documentElement.dataset.theme;
  return t === "light" || t === "dark" ? t : "auto";
}

function apply(t: ThemeChoice) {
  if (t === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  try {
    if (t === "auto") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, t);
  } catch {
    // Storage can be blocked (private mode). The choice still holds for this page.
  }
}

/**
 * The theme switch: cycles auto → light → dark. Auto follows the OS. It only sets data-theme on <html>;
 * every colour already carries both modes through light-dark().
 */
export function ThemeSwitch({ className, compact }: { className?: string; compact?: boolean }) {
  const [choice, setChoice] = useState<ThemeChoice | null>(null);
  // The rail and the top bar each hold a switch; an event keeps both labels in step.
  useEffect(() => {
    const sync = () => setChoice(read());
    sync();
    window.addEventListener("ahead:theme", sync);
    return () => window.removeEventListener("ahead:theme", sync);
  }, []);
  const label = choice ?? "auto";
  return (
    <button
      type="button"
      className={className}
      aria-label={`Theme: ${label}. Switch to ${NEXT[label]}.`}
      onClick={() => {
        const next = NEXT[label];
        apply(next);
        window.dispatchEvent(new Event("ahead:theme"));
      }}
    >
      <span aria-hidden="true">{compact ? label[0]!.toUpperCase() : label}</span>
    </button>
  );
}
