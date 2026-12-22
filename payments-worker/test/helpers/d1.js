// Минимальная реализация интерфейса Cloudflare D1 поверх встроенного node:sqlite.
// Нужна, чтобы тесты и локальный запуск гоняли настоящие SQL-запросы Worker по настоящей схеме.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SCHEMA_PATH = fileURLToPath(new URL("../../schema.sql", import.meta.url));

function normalize(values) {
  return values.map(value => (value === undefined ? null : typeof value === "boolean" ? Number(value) : value));
}

function plain(row) {
  return row ? { ...row } : null;
}

export function createD1({ schema = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  if (schema) sqlite.exec(readFileSync(SCHEMA_PATH, "utf8"));

  function statement(sql) {
    return {
      sql,
      values: [],
      bind(...values) { this.values = normalize(values); return this; },
      async first() { return plain(sqlite.prepare(sql).get(...this.values)); },
      async all() { return { results: sqlite.prepare(sql).all(...this.values).map(plain), success: true }; },
      async run() {
        const result = sqlite.prepare(sql).run(...this.values);
        return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
      },
    };
  }

  return {
    sqlite,
    exec: sql => sqlite.exec(sql),
    prepare: statement,
    async batch(statements) {
      const results = [];
      sqlite.exec("BEGIN");
      try {
        for (const item of statements) {
          if (/^\s*select/i.test(item.sql)) results.push(await item.all());
          else results.push(await item.run());
        }
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
      return results;
    },
  };
}
