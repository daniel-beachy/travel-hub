import { DatabaseSync } from "node:sqlite";
import { createTransactionRunner, type SqlDriver, type SqlValue } from "../src/index.ts";

/** An in-memory SQLite driver for tests. */
export function memDb(): SqlDriver {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  return {
    async all<T>(sql: string, params: SqlValue[] = []) {
      return db.prepare(sql).all(...params) as T[];
    },
    async run(sql: string, params: SqlValue[] = []) {
      return { changes: Number(db.prepare(sql).run(...params).changes) };
    },
    async exec(sql: string) {
      db.exec(sql);
    },
    transaction: createTransactionRunner((sql) => db.exec(sql)),
  };
}
