/**
 * The only SVGs Ahead draws (copy, external, chevron, and the theme switch's three): 16×16, 1.5px stroke, square caps. Everything else is a glyph set in Archivo
 * (→ ← ↗ + − × ✓ ·).
 */
const base = {
  width: 16,
  height: 16,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "square" as const,
  strokeLinejoin: "miter" as const,
  "aria-hidden": true,
  focusable: false,
};

export const CopyGlyph = () => (
  <svg {...base}><rect x="5" y="5" width="8" height="8" /><path d="M3 11V3h8" /></svg>
);
export const ExternalGlyph = () => (
  <svg {...base}><path d="M6 3h7v7M13 3 4 12" /></svg>
);
export const ChevronGlyph = () => (
  <svg {...base}><path d="m4 6 4 4 4-4" /></svg>
);
/** Theme switch: light. */
export const SunGlyph = () => (
  <svg {...base}><circle cx="8" cy="8" r="2.5" /><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.5 3.5l1 1M11.5 11.5l1 1M3.5 12.5l1-1M11.5 4.5l1-1" /></svg>
);
/** Theme switch: dark. */
export const MoonGlyph = () => (
  <svg {...base}><path d="M13 9.5A5.5 5.5 0 1 1 6.5 3a4.5 4.5 0 0 0 6.5 6.5Z" /></svg>
);
/** Theme switch: auto, half light and half dark, following the OS. */
export const AutoGlyph = () => (
  <svg {...base}><circle cx="8" cy="8" r="5.5" /><path d="M8 2.5a5.5 5.5 0 0 0 0 11Z" fill="currentColor" stroke="none" /></svg>
);
