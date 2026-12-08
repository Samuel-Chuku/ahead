import type { Store } from "../store/Store";
import { fundingEdges, salesFor } from "../indexer/queries";
import { foldFeatures, WINDOW_LONG_DAYS, WINDOW_SHORT_DAYS, DAY, type Features } from "./featureFold";

export * from "./featureFold";

/**
 * Feature set for one merchant, windows ending at `asOfTime`. A sale is in the 30-day window when
 * asOfTime - 30 days < block_time <= asOfTime (likewise for 7 days). Three SQL statements in total; the maths is
 * foldFeatures, which the simulator runs too.
 */
export async function computeFeatures(
  store: Store,
  merchant: string,
  asOf: { time: number; block: number },
): Promise<Features> {
  const m = merchant.toLowerCase();
  const from30 = asOf.time - WINDOW_LONG_DAYS * DAY + 1;
  const sales = await salesFor(store, m, from30, asOf.time);
  const edges = await fundingEdges(store, m, from30);
  const [own] = await store.query<{ addrs: string | null; written_off: number; delinquent_closed: number }>(
    `SELECT (SELECT json_group_array(address) FROM merchant_addresses WHERE merchant = ?) AS addrs,
            EXISTS (SELECT 1 FROM ahead_events WHERE event = 'WrittenOff' AND json_extract(args_json, '$.merchant') = ?) AS written_off,
            EXISTS (SELECT 1 FROM ahead_events d JOIN ahead_events c
                      ON json_extract(c.args_json, '$.advanceId') = json_extract(d.args_json, '$.advanceId')
                     WHERE d.event = 'Delinquent' AND c.event = 'AdvanceClosed'
                       AND json_extract(d.args_json, '$.merchant') = ?
                       AND json_extract(c.args_json, '$.merchant') = ?
                       AND (c.block_number > d.block_number OR (c.block_number = d.block_number AND c.log_index > d.log_index))
                   ) AS delinquent_closed`,
    [m, m, m, m],
  );
  return foldFeatures({
    merchant: m,
    asOf,
    sales,
    funded: new Set(edges.map((e) => e.to)),
    own: new Set<string>(JSON.parse(own?.addrs ?? "[]")),
    writtenOff: own?.written_off === 1,
    delinquentThenClosed: own?.delinquent_closed === 1,
  });
}
