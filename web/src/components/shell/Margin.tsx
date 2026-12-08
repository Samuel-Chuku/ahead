import { aheadDeployments } from "@aevum-kit/aevum";
import s from "./Shell.module.css";

const POOL = aheadDeployments.aevum?.pool;

/**
 * The ledger's running head down the right edge: what Ahead is and where it lives, repeated like the folio
 * line on a ledger page. Decorative only, so it's hidden from assistive tech; the same facts are in the page.
 */
export function Margin() {
  const line = `Ahead · working capital, repaid as a share of every sale · Aevum testnet · chain 44005 · tUSD8 ${POOL ? `· pool ${POOL.slice(0, 6)}…${POOL.slice(-4)} ` : ""}· `;
  return (
    <div className={s.margin} aria-hidden="true">
      <span className="ah-label">{line.repeat(4)}</span>
    </div>
  );
}
