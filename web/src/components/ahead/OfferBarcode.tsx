import { shortHash } from "@/lib/format";
import { hashBits } from "@/lib/ticket";
import { ExternalGlyph } from "./glyphs";
import s from "./Ticket.module.css";

/**
 * The offer barcode: the 256 bits of the real offer hash, one 2-unit slot per bit after an 8-unit quiet zone,
 * a 1.5-unit bar for each set bit. Never lime.
 */
export function OfferBarcode({ hash, caption, href }: { hash: string; caption: string; href?: string | null }) {
  const bits = hashBits(hash);
  const text = `${caption} · ${shortHash(hash)}`;
  return (
    <div className={s.barcode}>
      <svg className={s.bars} viewBox="0 0 528 28" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        {bits.map((on, i) => (on ? <rect key={i} x={8 + i * 2} y={0} width={1.5} height={28} fill="currentColor" /> : null))}
      </svg>
      {href ? (
        <a className={s.caption} href={href} target="_blank" rel="noreferrer">
          {text}
          <ExternalGlyph />
          <span className="ah-sr">View the acceptance on the explorer</span>
        </a>
      ) : (
        <span className={s.caption}>{text}</span>
      )}
    </div>
  );
}
