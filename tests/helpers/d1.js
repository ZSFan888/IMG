import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

export function applyMigrations(db) {
  const raw = db.raw || db;
  const directory = new URL("../../migrations/", import.meta.url);
  for (const file of readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort())
    raw.exec(readFileSync(new URL(file, directory), "utf8"));
  return db;
}
export function createD1({ migrate = true } = {}) {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  class Statement {
    constructor(sql, args = []) {
      this.sql = sql;
      this.args = args;
    }
    bind(...args) {
      return new Statement(this.sql, args);
    }
    async first(column) {
      const row = raw.prepare(this.sql).get(...this.args);
      return row ? (column ? row[column] : { ...row }) : null;
    }
    execute() {
      const statement = raw.prepare(this.sql);
      if (statement.columns().length)
        return {
          success: true,
          results: statement.all(...this.args).map((row) => ({ ...row })),
          meta: { changes: 0 },
        };
      const result = statement.run(...this.args);
      return {
        success: true,
        results: [],
        meta: {
          changes: Number(result.changes),
          last_row_id: Number(result.lastInsertRowid),
        },
      };
    }
    async run() {
      return this.execute();
    }
    async all() {
      return this.execute();
    }
  }
  const db = {
    raw,
    prepare(sql) {
      return new Statement(sql);
    },
    async batch(statements) {
      raw.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.execute());
        raw.exec("COMMIT");
        return results;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(sql) {
      raw.exec(sql);
      return { count: 1, duration: 0 };
    },
    close() {
      raw.close();
    },
  };
  return migrate ? applyMigrations(db) : db;
}
