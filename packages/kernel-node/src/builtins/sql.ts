// Zero-dependency built-in `sql` helper backed by Node's built-in `node:sqlite` (DatabaseSync).
// Supports parameterized tagged templates, loading JS arrays / JSON / CSV files into tables, and plain-object results.
import { readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import type { SQLInputValue } from "node:sqlite";
import { DatabaseSync } from "node:sqlite";

export type SqlRow = Record<string, unknown>;

export type SqlFunction = {
  (strings: TemplateStringsArray, ...values: readonly unknown[]): SqlRow[];
  readonly from: (
    table: string,
    rows: readonly unknown[],
  ) => { readonly table: string; readonly rows: number };
  readonly load: (
    table: string,
    filePath: string,
  ) => { readonly table: string; readonly rows: number };
  readonly query: (statement: string, params?: readonly unknown[]) => SqlRow[];
  readonly exec: (statement: string) => void;
  readonly tables: () => readonly { readonly name: string; readonly rows: number }[];
};

const safeIdentifier = /^[A-Za-z_][A-Za-z0-9_]*$/u;

function quoteId(name: string): string {
  if (!safeIdentifier.test(name)) {
    throw new TypeError(
      `sql: invalid identifier ${JSON.stringify(name)} (use letters, digits, and _)`,
    );
  }
  return `"${name}"`;
}

function toSqlValue(value: unknown): SQLInputValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "bigint") return value;
  if (value instanceof Uint8Array) return value;
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value);
}

function toPlainRow(raw: unknown): SqlRow {
  if (raw === null || typeof raw !== "object") return { value: raw };
  const out: SqlRow = {};
  for (const [k, v] of Object.entries(raw)) out[k] = v;
  return out;
}

/** Lightweight RFC 4180 delimited parser for `sql.load(table, "data.csv" | "data.tsv")`. */
function parseDelimited(text: string, delimiter: "," | "\t" = ","): SqlRow[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch ?? "";
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = [];
    } else {
      field += ch ?? "";
    }
  }
  row.push(field);
  if (row.some((cell) => cell !== "")) rows.push(row);
  const [header, ...body] = rows;
  if (header === undefined || header.length === 0) return [];
  const cols = header.map((col, idx) => {
    const cleaned = col
      .trim()
      .replace(/[^A-Za-z0-9_]+/gu, "_")
      .replace(/^_+|_+$/gu, "");
    return cleaned === "" || /^\d/u.test(cleaned) ? `col_${String(idx + 1)}` : cleaned;
  });
  return body.map((cells) => {
    const record: SqlRow = {};
    for (let i = 0; i < cols.length; i += 1) {
      const col = cols[i] ?? `col_${String(i + 1)}`;
      const raw = (cells[i] ?? "").trim();
      if (raw === "") record[col] = null;
      else if (/^-?\d+(?:\.\d+)?$/u.test(raw)) record[col] = Number(raw);
      else record[col] = raw;
    }
    return record;
  });
}

function columnType(values: readonly unknown[]): "INTEGER" | "REAL" | "TEXT" {
  let sawInt = false;
  let sawReal = false;
  for (const v of values) {
    if (v === null || v === undefined) continue;
    if (typeof v === "boolean") {
      sawInt = true;
      continue;
    }
    if (typeof v === "number") {
      if (Number.isInteger(v)) sawInt = true;
      else sawReal = true;
      continue;
    }
    return "TEXT";
  }
  if (sawReal) return "REAL";
  return sawInt ? "INTEGER" : "TEXT";
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Creates the server realm's in-memory `sql` helper backed by `node:sqlite`. */
export function createSql(cwd: string): SqlFunction {
  let instance: DatabaseSync | undefined;
  const db = (): DatabaseSync => {
    instance ??= new DatabaseSync(":memory:");
    return instance;
  };

  const query = (statement: string, params: readonly unknown[] = []): SqlRow[] => {
    const stmt = db().prepare(statement);
    const args = params.map(toSqlValue);
    const trimmed = statement.trimStart().toUpperCase();
    const reads =
      trimmed.startsWith("SELECT") ||
      trimmed.startsWith("WITH") ||
      trimmed.startsWith("PRAGMA") ||
      trimmed.startsWith("EXPLAIN") ||
      trimmed.includes("RETURNING");
    if (reads) return stmt.all(...args).map(toPlainRow);
    const info = stmt.run(...args);
    return [{ changes: Number(info.changes), lastInsertRowid: Number(info.lastInsertRowid) }];
  };

  const from = (table: string, rows: readonly unknown[]) => {
    const quoted = quoteId(table);
    const records: Record<string, unknown>[] = rows.map((row) =>
      isObjectRecord(row) ? row : { value: row },
    );
    const colSet = new Set<string>();
    for (const rec of records) for (const k of Object.keys(rec)) colSet.add(k);
    const cols = [...colSet];
    if (cols.length === 0) {
      db().exec(`DROP TABLE IF EXISTS ${quoted}; CREATE TABLE ${quoted} ("value" TEXT);`);
      return { table, rows: 0 };
    }
    const defs = cols.map((col) => {
      const sample = records.slice(0, 200).map((r) => r[col]);
      return `${quoteId(col)} ${columnType(sample)}`;
    });
    const database = db();
    database.exec(`DROP TABLE IF EXISTS ${quoted}; CREATE TABLE ${quoted} (${defs.join(", ")});`);
    const placeholders = cols.map(() => "?").join(", ");
    const insert = database.prepare(
      `INSERT INTO ${quoted} (${cols.map(quoteId).join(", ")}) VALUES (${placeholders})`,
    );
    database.exec("BEGIN");
    try {
      for (const rec of records) insert.run(...cols.map((col) => toSqlValue(rec[col])));
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return { table, rows: records.length };
  };

  const load = (table: string, filePath: string) => {
    const full = resolve(cwd, filePath);
    const raw = readFileSync(full, "utf8");
    const ext = extname(full).toLowerCase();
    if (ext === ".csv") return from(table, parseDelimited(raw, ","));
    if (ext === ".tsv") return from(table, parseDelimited(raw, "\t"));
    if (ext === ".ndjson") {
      const items = raw
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .map((line): unknown => JSON.parse(line));
      return from(table, items);
    }
    const parsed: unknown = JSON.parse(raw);
    return from(table, Array.isArray(parsed) ? parsed : [parsed]);
  };

  const execSql = (statement: string): void => {
    db().exec(statement);
  };

  const tables = () => {
    const names = db()
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((r) => {
        const name = toPlainRow(r).name;
        return typeof name === "string" ? name : "";
      })
      .filter((name) => name !== "");
    return names.map((name) => {
      const first = db()
        .prepare(`SELECT COUNT(*) AS count FROM ${quoteId(name)}`)
        .get();
      return { name, rows: Number(toPlainRow(first).count ?? 0) };
    });
  };

  const tag = (strings: TemplateStringsArray, ...values: readonly unknown[]): SqlRow[] => {
    let statement = strings[0] ?? "";
    for (let i = 0; i < values.length; i += 1) {
      statement += `?${strings[i + 1] ?? ""}`;
    }
    return query(statement, values);
  };

  return Object.freeze(
    Object.assign(tag, {
      from,
      load,
      query,
      exec: execSql,
      tables,
    }),
  );
}
