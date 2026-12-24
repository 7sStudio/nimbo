// Tests the built-in `sql` helper: StatementSync.columns() query classification and RFC 4180 CSV loading.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { createSql } from "./sql.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nimbo-sql-"));
  dirs.push(dir);
  return dir;
}

describe("createSql queries", () => {
  it("keeps any column name, and loads a table of a SQLite file", () => {
    const sql = createSql(process.cwd());
    sql.from("people", [{ "first name": "Ada", 'a "b"': 1 }]);
    expect(sql`SELECT "first name" FROM people`).toEqual([{ "first name": "Ada" }]);

    const dir = tempDir();
    const file = new DatabaseSync(join(dir, "shop.sqlite"));
    file.exec("CREATE TABLE orders (id INTEGER); INSERT INTO orders VALUES (7)");
    file.close();
    expect(createSql(dir).load("orders", "shop.sqlite")).toEqual({ table: "orders", rows: 1 });
  });

  it("uses StatementSync.columns() so commented SELECTs return rows and 'returning' string literals run as writes", () => {
    const sql = createSql(tempDir());
    sql.exec("CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, note TEXT)");

    const inserted = sql`INSERT INTO items (note) VALUES ('returning')`;
    expect(inserted).toEqual([{ changes: 1, lastInsertRowid: 1 }]);

    const returned = sql`INSERT INTO items (note) VALUES (${"second"}) RETURNING id, note`;
    expect(returned).toEqual([{ id: 2, note: "second" }]);

    const commented = sql`-- leading comment
SELECT id, note FROM items ORDER BY id`;
    expect(commented).toEqual([
      { id: 1, note: "returning" },
      { id: 2, note: "second" },
    ]);

    const blockCommented = sql`/* block comment */ SELECT COUNT(*) AS total FROM items`;
    expect(blockCommented).toEqual([{ total: 2 }]);
  });
});

describe("createSql CSV loading", () => {
  it("keeps leading-zero ZIP codes and >53-bit integers as strings, preserves quoted whitespace, and deduplicates headers", () => {
    const dir = tempDir();
    const csv = [
      "zip,big_id,safe_id,ratio,label,Price ($),Price (€),a,A",
      '02138,9007199254740993,9007199254740991,0.5,"  padded text  ",10,9,1,2',
      '"00701",12345678901234567890,0,-0.25,"   ",20,18,3,4',
    ].join("\n");
    writeFileSync(join(dir, "data.csv"), csv);

    const sql = createSql(dir);
    expect(sql.load("records", "data.csv")).toEqual({ table: "records", rows: 2 });

    const rows = sql`SELECT * FROM records`;
    expect(rows).toEqual([
      {
        zip: "02138",
        big_id: "9007199254740993",
        safe_id: 9007199254740991,
        ratio: 0.5,
        label: "  padded text  ",
        Price: 10,
        Price_2: 9,
        a: 1,
        A_2: 2,
      },
      {
        zip: "00701",
        big_id: "12345678901234567890",
        safe_id: 0,
        ratio: -0.25,
        label: "   ",
        Price: 20,
        Price_2: 18,
        a: 3,
        A_2: 4,
      },
    ]);
  });
});
