/**
 * The only way the indexer and queries touch the database. It is plain SQL in, rows out, so a second
 * SQLite backend (Cloudflare D1, better-sqlite3) only has to implement these three calls.
 */
export type SqlValue = string | number | bigint | null;

export interface Statement {
  sql: string;
  params: SqlValue[];
}

export interface Store {
  /** Runs one statement and returns its rows. */
  query<T = Record<string, SqlValue>>(sql: string, params?: SqlValue[]): Promise<T[]>;
  /** Runs every statement in one transaction: all of them apply, or none do. */
  batch(statements: Statement[]): Promise<void>;
  /** Statements executed so far (each query is 1, each batch is its length). */
  readonly statementCount: number;
  close(): Promise<void>;
}
