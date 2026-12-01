import { back, clock, exact, owed as owedFmt, percent, shortOrder, withUnit } from "@/lib/format";
import { cellRepayments, filledCells, type TicketRepayment } from "@/lib/ticket";
import { ExternalGlyph } from "./glyphs";
import s from "./Ticket.module.css";

export type MeterMode = "owed" | "active" | "repaid" | "blocked";

interface Props {
  owed: bigint;
  /** The repaid amount the meter currently shows (it steps toward the real value one cell at a time). */
  shownCells: number;
  repaid: bigint;
  repayments: TicketRepayment[];
  mode: MeterMode;
  /** Cells covered by a sale this browser has submitted and is waiting on. */
  pendingCells?: number;
  txUrl: (hash: string) => string | null;
}

/**
 * The repayment meter: 40 cells in 4 groups of 10 (20 in 2 under 960px). Cell n is repaid when
 * repaid >= owed × (n + 1) / cells. Each repaid cell is lime and links to the sales that filled it.
 */
export function RepaymentMeter(p: Props) {
  const label = `${back(p.repaid, "headline")} of ${withUnit(owedFmt(p.owed, "headline"))} repaid, ${percent(p.repaid, p.owed).replace("%", " percent")}`;
  return (
    <div role="meter" aria-valuemin={0} aria-valuemax={Number(p.owed)} aria-valuenow={Number(p.repaid)} aria-valuetext={label}>
      <Cells {...p} cells={40} groups={4} className={s.wide} />
      <Cells {...p} cells={20} groups={2} className={s.narrow} />
    </div>
  );
}

function Cells(p: Props & { cells: number; groups: number; className: string }) {
  // shownCells is counted in 40ths; the 20-cell meter fills a cell per two (floor(floor(40r/o)/2) = floor(20r/o)).
  const shown = p.mode === "repaid" ? p.cells : Math.floor((p.shownCells * p.cells) / 40);
  const pending = Math.floor(((p.pendingCells ?? 0) * p.cells) / 40);
  const sales = cellRepayments(p.repayments, p.owed, p.cells);
  const per = p.cells / p.groups;
  const caretAt = (p.mode === "active" || p.mode === "blocked") && shown > 0 && shown < p.cells ? shown - 1 : -1;

  const cell = (n: number) => {
    const repaid = p.mode !== "owed" && n < shown;
    const isPending = !repaid && p.mode === "active" && n < shown + pending;
    const blocked = !repaid && p.mode === "blocked";
    const cls = [s.cell, repaid && s.cellRepaid, isPending && s.cellPending, blocked && s.cellBlocked, n === caretAt && s.caret]
      .filter(Boolean)
      .join(" ");
    if (!repaid) return <div key={n} className={cls} />;
    const side = n < p.cells / 4 ? s.tipStart : n >= (p.cells * 3) / 4 ? s.tipEnd : "";
    return (
      <div key={n} className={cls} tabIndex={0} aria-label={`Cell ${n + 1}: repaid through sales`}>
        <div className={`${s.tip} ${side}`}>
          {sales[n]!.map((r) => {
            const url = p.txUrl(r.txHash);
            const text = `+${withUnit(exact(r.amount))}${r.orderId ? ` · order ${shortOrder(r.orderId)}` : ""} · ${clock(r.blockTime)}`;
            return url ? (
              <a key={`${r.txHash}${r.orderId}`} href={url} target="_blank" rel="noreferrer">
                {text} <ExternalGlyph />
              </a>
            ) : (
              <span key={`${r.txHash}${r.orderId}`}>{text}</span>
            );
          })}
        </div>
      </div>
    );
  };

  const marks = p.groups === 4 ? ["0", "25%", "50%", "75%"] : ["0", "50%"];
  return (
    <div className={p.className}>
      <div className={`${s.meter} ${p.groups === 2 ? s.twoCols : ""}`}>
        {Array.from({ length: p.groups }, (_, g) => (
          <div key={g} className={s.group}>
            {Array.from({ length: per }, (_, i) => cell(g * per + i))}
          </div>
        ))}
      </div>
      <div className={`${s.ruler} ${p.groups === 2 ? s.twoCols : ""}`} aria-hidden="true">
        {marks.map((m, i) => (
          <div key={m} className={`${s.tick} ${i === marks.length - 1 ? s.tickLast : ""} ah-label`}>
            <span>{m}</span>
            {i === marks.length - 1 && <span>100%</span>}
          </div>
        ))}
      </div>
    </div>
  );
}
