import { shortHash } from "@/lib/format";
import { hashBits } from "@/lib/ticket";
import { TxRef } from "./TxRef";
import s from "./Ticket.module.css";

/**
 * The offer barcode: the 256 bits of the real offer hash, one 2-unit slot per bit after an 8-unit quiet zone,
 * a 1.5-unit bar for each set bit. Never lime.
 *
 * Caption: `Offer · 0x9f3a…c21e` (the offer hash, no link yet), or once accepted `Advance #3` and the
 * acceptance transaction.
 */
export function OfferBarcode({ hash, advanceId, acceptTxHash }: { hash: string; advanceId?: string; acceptTxHash?: string }) {
  const bits = hashBits(hash);
  return (
    <div className={s.barcode}>
      <svg className={s.bars} viewBox="0 0 528 28" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        {bits.map((on, i) => (on ? <rect key={i} x={8 + i * 2} y={0} width={1.5} height={28} fill="currentColor" /> : null))}
      </svg>
      {advanceId !== undefined && acceptTxHash ? (
        <TxRef className={s.caption} hash={acceptTxHash} withHash>
          Advance #{advanceId}
        </TxRef>
      ) : (
        <span className={s.caption}>
          {advanceId !== undefined ? `Advance #${advanceId}` : "Offer"} · {shortHash(hash)}
        </span>
      )}
    </div>
  );
}
