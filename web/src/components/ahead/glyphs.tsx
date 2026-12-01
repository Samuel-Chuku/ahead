/**
 * The only four SVGs Ahead draws: 16×16, 1.5px stroke, square caps. Everything else is a glyph set in Archivo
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
export const WalletGlyph = () => (
  <svg {...base}><rect x="2" y="4" width="12" height="9" /><path d="M2 7h12M11 10h1" /></svg>
);
