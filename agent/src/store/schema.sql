-- Ahead index (design doc Section 18, item 7, D6). Everything here is rebuildable from chain.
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
