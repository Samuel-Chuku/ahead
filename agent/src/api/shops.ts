import { getAddress, isAddressEqual, recoverTypedDataAddress, type Address, type Hex } from "viem";
import type { Store } from "../store/Store";
import { DAY } from "../underwriter/features";
import { REQUEST_MAX_AGE_S, REQUEST_MAX_FUTURE_S } from "./auth";

/**
 * The shop directory: every shop registered on the checkout, with the
 * name and category the shop set for itself and its last 30 days of sales. Registration is the chain's (the
 * indexer's merchant_addresses); names are this module's (shop_profiles), written only with the shop's own
 * EIP-712 signature.
 */

export const SHOPS_MAX = 200;
export const NAME_MIN = 2;
export const NAME_MAX = 32;
/** Letters (any script), digits, spaces and & ' . - ; trimmed, no double spaces. */
const NAME_RE = /^[\p{L}\p{N}&'.\- ]+$/u;
export const CATEGORIES = ["Groceries", "Food & drink", "Fashion", "Electronics", "Beauty", "Services", "Crafts", "Other"] as const;
/** The demo shops' names: nobody else may take them (case-insensitive). */
export const RESERVED_NAMES = ["Mama's Provisions", "Bright Star Gadgets"];

export interface ShopProfile {
  merchant: Address;
  name: string;
  category: string;
  issuedAt: bigint;
}

export function shopProfileTypedData(chainId: number, p: ShopProfile) {
  return {
    domain: { name: "Ahead Shops", version: "1", chainId },
    types: {
      ShopProfile: [
        { name: "merchant", type: "address" },
        { name: "name", type: "string" },
        { name: "category", type: "string" },
        { name: "issuedAt", type: "uint64" },
      ],
    } as const,
    primaryType: "ShopProfile" as const,
    message: { ...p },
  };
}

export type ShopErrorCode =
  | "invalid_name"
  | "invalid_category"
  | "bad_signature"
  | "wrong_signer"
  | "merchant_mismatch"
  | "request_expired"
  | "request_in_future"
  | "not_registered"
  | "name_taken";

const STATUS: Record<ShopErrorCode, number> = {
  invalid_name: 400,
  invalid_category: 400,
  bad_signature: 401,
  wrong_signer: 401,
  merchant_mismatch: 401,
  request_expired: 401,
  request_in_future: 401,
  not_registered: 409,
  name_taken: 409,
};

export class ShopError extends Error {
  readonly httpStatus: number;
  constructor(readonly code: ShopErrorCode) {
    super(code);
    this.name = "ShopError";
    this.httpStatus = STATUS[code];
  }
}

export interface ShopRow {
  address: string;
  name: string | null;
  category: string | null;
  registeredBlock: number;
  sales30: number;
  volume30: string;
}

export interface StoredProfile {
  merchant: string;
  name: string;
  category: string;
  issuedAt: number;
}

/** The name as stored: trimmed, single spaces. Null if it breaks the rules. */
export function cleanName(raw: string): string | null {
  const name = raw.trim();
  if (name.length < NAME_MIN || name.length > NAME_MAX) return null;
  if (/\s{2,}/.test(name) || !NAME_RE.test(name)) return null;
  return name;
}

export class Shops {
  constructor(
    private readonly store: Store,
    private readonly chainId: number,
    private readonly blockTime: (block: bigint) => Promise<number>,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  /** Registered shops, newest registration first, at most SHOPS_MAX, with names and 30-day sales as of `asOf`. One query. */
  async list(asOf: number): Promise<ShopRow[]> {
    const since = (await this.blockTime(BigInt(asOf))) - 30 * DAY;
    const rows = await this.store.query<{
      merchant: string;
      registered_block: number;
      name: string | null;
      category: string | null;
      sales30: number;
      volume30: string | null;
    }>(
      `SELECT r.merchant, r.registered_block, p.name, p.category,
              COUNT(s.order_id) AS sales30, CAST(COALESCE(SUM(CAST(s.amount AS INTEGER)), 0) AS TEXT) AS volume30
         FROM (SELECT merchant, MIN(from_block) AS registered_block FROM merchant_addresses
                WHERE merchant = address AND from_block <= ? GROUP BY merchant) r
         LEFT JOIN shop_profiles p ON p.merchant = r.merchant
         LEFT JOIN sales s ON s.merchant = r.merchant AND s.block_number <= ? AND s.block_time >= ?
        GROUP BY r.merchant
        ORDER BY r.registered_block DESC, r.merchant
        LIMIT ?`,
      [asOf, asOf, since, SHOPS_MAX],
    );
    return rows.map((r) => ({
      address: r.merchant,
      name: r.name,
      category: r.category,
      registeredBlock: Number(r.registered_block),
      sales30: Number(r.sales30),
      volume30: r.volume30 ?? "0",
    }));
  }

  /**
   * Saves a shop's name and category, signed by the shop. Checks in the order of the design doc; throws
   * ShopError with the first rule broken. Idempotent: the same signed profile twice stores one row, and an
   * older one (by issuedAt) never overwrites a newer one. Returns what is stored.
   */
  async saveProfile(merchant: Address, p: ShopProfile, signature: Hex): Promise<StoredProfile> {
    const name = cleanName(p.name);
    if (name === null || name !== p.name) throw new ShopError("invalid_name");
    if (!(CATEGORIES as readonly string[]).includes(p.category)) throw new ShopError("invalid_category");

    let signer: Address;
    try {
      signer = await recoverTypedDataAddress({ ...shopProfileTypedData(this.chainId, p), signature });
    } catch {
      throw new ShopError("bad_signature");
    }
    if (!isAddressEqual(signer, p.merchant)) throw new ShopError("wrong_signer");
    if (!isAddressEqual(p.merchant, merchant)) throw new ShopError("merchant_mismatch");
    const now = this.now();
    const issued = Number(p.issuedAt);
    if (issued < now - REQUEST_MAX_AGE_S) throw new ShopError("request_expired");
    if (issued > now + REQUEST_MAX_FUTURE_S) throw new ShopError("request_in_future");

    const m = getAddress(merchant).toLowerCase();
    const reg = await this.store.query(`SELECT 1 FROM merchant_addresses WHERE merchant = ? AND address = ? LIMIT 1`, [m, m]);
    if (reg.length === 0) throw new ShopError("not_registered");

    const key = name.toLowerCase();
    if (RESERVED_NAMES.some((r) => r.toLowerCase() === key)) throw new ShopError("name_taken");
    const holder = await this.store.query<{ merchant: string }>(`SELECT merchant FROM shop_profiles WHERE name_key = ?`, [key]);
    if (holder.length > 0 && holder[0]!.merchant !== m) throw new ShopError("name_taken");

    // Newer issuedAt wins; an equal or older one is a replay or a stale write, and leaves the row as it is.
    try {
      await this.store.batch([
      {
        sql: `INSERT INTO shop_profiles (merchant, name, name_key, category, issued_at, signature, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (merchant) DO UPDATE SET
                name = excluded.name, name_key = excluded.name_key, category = excluded.category,
                issued_at = excluded.issued_at, signature = excluded.signature, updated_at = excluded.updated_at
              WHERE excluded.issued_at > shop_profiles.issued_at`,
        params: [m, name, key, p.category, issued, signature.toLowerCase(), now],
      },
      ]);
    } catch (err) {
      // Two shops racing for one name: the unique index decides, and the loser hears the name is taken.
      if (/UNIQUE/i.test((err as Error).message)) throw new ShopError("name_taken");
      throw err;
    }
    return (await this.profile(m))!;
  }

  async profile(merchant: string): Promise<StoredProfile | null> {
    const rows = await this.store.query<{ merchant: string; name: string; category: string; issued_at: number }>(
      `SELECT merchant, name, category, issued_at FROM shop_profiles WHERE merchant = ?`,
      [merchant.toLowerCase()],
    );
    const r = rows[0];
    return r ? { merchant: r.merchant, name: r.name, category: r.category, issuedAt: Number(r.issued_at) } : null;
  }
}
