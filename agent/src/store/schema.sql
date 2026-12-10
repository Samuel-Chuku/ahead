-- Ahead index (design doc Section 18, item 7). Everything here is rebuildable from chain.
-- Amounts are TEXT decimal strings of raw 6-decimal units. Addresses and hashes are lowercase hex.

CREATE TABLE IF NOT EXISTS ahead_events (
  tx_hash      TEXT    NOT NULL,
  log_index    INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  block_time   INTEGER NOT NULL,
  contract     TEXT    NOT NULL,  -- 'checkout' or 'pool'
  event        TEXT    NOT NULL,
  args_json    TEXT    NOT NULL,  -- bigints as decimal strings
  PRIMARY KEY (tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS ahead_events_event_block ON ahead_events (event, block_number);

-- Materialised from Paid.
CREATE TABLE IF NOT EXISTS sales (
  merchant     TEXT    NOT NULL,
  order_id     TEXT    NOT NULL,
  payer        TEXT    NOT NULL,
  amount       TEXT    NOT NULL,
  holdback     TEXT    NOT NULL,
  block_number INTEGER NOT NULL,
  block_time   INTEGER NOT NULL,
  tx_hash      TEXT    NOT NULL,
  log_index    INTEGER NOT NULL,
  PRIMARY KEY (tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS sales_merchant_time ON sales (merchant, block_time);
CREATE INDEX IF NOT EXISTS sales_payer_block ON sales (payer, block_number);

-- Every address a merchant has received with: the merchant itself and each payout address
-- (MerchantRegistered, PayoutChanged). from_block is when it was first seen.
CREATE TABLE IF NOT EXISTS merchant_addresses (
  merchant   TEXT    NOT NULL,
  address    TEXT    NOT NULL,
  from_block INTEGER NOT NULL,
  PRIMARY KEY (merchant, address)
);

-- Every tUSD8 Transfer in range, unfiltered.
CREATE TABLE IF NOT EXISTS transfers (
  tx_hash      TEXT    NOT NULL,
  log_index    INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  block_time   INTEGER NOT NULL,
  from_addr    TEXT    NOT NULL,
  to_addr      TEXT    NOT NULL,
  amount       TEXT    NOT NULL,
  PRIMARY KEY (tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS transfers_from ON transfers (from_addr);
CREATE INDEX IF NOT EXISTS transfers_to ON transfers (to_addr);

-- Last block fully indexed, per stream.
CREATE TABLE IF NOT EXISTS cursors (
  stream       TEXT    PRIMARY KEY,
  block_number INTEGER NOT NULL
);

-- Block timestamp cache (seconds).
CREATE TABLE IF NOT EXISTS blocks (
  number INTEGER PRIMARY KEY,
  time   INTEGER NOT NULL
);

-- Underwriter (design doc Section 18, item 8). Not rebuildable from chain: back these up with the volume.

-- Every offer the agent signed. status: open (can be returned again), stale (no longer within the pool's
-- caps or replaced), accepted (OfferAccepted indexed), expired.
CREATE TABLE IF NOT EXISTS offers (
  offer_hash   TEXT    PRIMARY KEY,  -- pool.hashOffer(offer), the EIP-712 digest
  merchant     TEXT    NOT NULL,
  principal    TEXT    NOT NULL,     -- raw 6-decimal units
  fee_bps      INTEGER NOT NULL,
  holdback_bps INTEGER NOT NULL,
  term_days    INTEGER NOT NULL,
  nonce        TEXT    NOT NULL,     -- uint256 as a decimal string
  expires_at   INTEGER NOT NULL,     -- unix seconds
  signature    TEXT    NOT NULL,
  decision_id  INTEGER NOT NULL,
  status       TEXT    NOT NULL DEFAULT 'open',
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS offers_merchant_status ON offers (merchant, status);

-- Every underwriting decision (offer or decline), for the /agent page.
CREATE TABLE IF NOT EXISTS decisions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant         TEXT    NOT NULL,
  created_at       INTEGER NOT NULL,
  as_of_block      INTEGER NOT NULL,
  decision         TEXT    NOT NULL,  -- 'offer' or 'decline'
  reasons_json     TEXT    NOT NULL,  -- decline reasons in priority order; [] for an offer
  tier             TEXT,
  terms_json       TEXT,              -- principal, fee, holdback, term, fee amount, total owed
  features_json    TEXT    NOT NULL,
  rationale        TEXT,
  rationale_source TEXT,              -- 'llm' or 'template'
  offer_hash       TEXT
);
CREATE INDEX IF NOT EXISTS decisions_merchant ON decisions (merchant, id);

-- A shop's name and category, set by the shop itself with an EIP-712 signature.
-- Not rebuildable from chain: back these up with the volume. name_key is the lowercased name, so names are unique.
CREATE TABLE IF NOT EXISTS shop_profiles (
  merchant   TEXT    PRIMARY KEY,
  name       TEXT    NOT NULL,
  name_key   TEXT    NOT NULL UNIQUE,
  category   TEXT    NOT NULL,
  issued_at  INTEGER NOT NULL,
  signature  TEXT    NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Watchdog (design doc 2026-12-10-smart-accounts): what it did through its session key, one row per finding,
-- and where it started watching. Not rebuildable from chain.
CREATE TABLE IF NOT EXISTS watchdog_actions (
  key        TEXT    PRIMARY KEY,  -- the finding (rule:detail) or drill:<time>; a finding is acted on once
  created_at INTEGER NOT NULL,
  kind       TEXT    NOT NULL,     -- 'revoke' or 'drill'
  rule       TEXT    NOT NULL,
  reason     TEXT    NOT NULL,
  tx_hash    TEXT,
  status     TEXT    NOT NULL,     -- 'sending', 'sent', 'failed'
  error      TEXT
);
CREATE TABLE IF NOT EXISTS watchdog_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
