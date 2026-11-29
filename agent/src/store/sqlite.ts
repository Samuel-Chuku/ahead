import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { SqlValue, Statement, Store } from "./Store";

const SCHEMA = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

export interface SqliteStoreOptions {
  /** Test seam: called before each statement of a batch, so a test can fail it halfway. */
  beforeBatchStatement?: (index: number, statement: Statement) => void;
}

/** Store on Node's built-in node:sqlite. WAL mode; `path` ":memory:" for tests. */
export class SqliteStore implements Store {
  private readonly db: DatabaseSync;
  private readonly prepared = new Map<string, StatementSync>();
  statementCount = 0;

  constructor(
    path: string,
    private readonly options: SqliteStoreOptions = {},
  ) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
  }

  async query<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    this.statementCount++;
    return this.stmt(sql).all(...params) as T[];
  }

  async batch(statements: Statement[]): Promise<void> {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      statements.forEach((s, i) => {
        this.options.beforeBatchStatement?.(i, s);
        this.statementCount++;
        this.stmt(s.sql).run(...s.params);
      });
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }

  private stmt(sql: string): StatementSync {
    let s = this.prepared.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.prepared.set(sql, s);
    }
    return s;
  }
}
