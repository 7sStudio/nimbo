// Unit tests for notebook data file drag-and-drop: starter cell generation for .csv/.tsv/.json/.ndjson/.sqlite/.db,
// table identifier sanitization, chunked base64 encoding, overlay drag depth tracking, and upload -> insert -> run flow.
import { describe, expect, it } from "vitest";

import type { NewToast } from "../store/toasts.js";
import {
  bytesToBase64,
  fileKindOf,
  isSupportedDataFile,
  maxDropBytes,
  starterCellSource,
  tableNameFromPath,
  useFileDrop,
} from "./useFileDrop.js";

describe("fileKindOf & isSupportedDataFile", () => {
  it("classifies tabular and sqlite files case-insensitively and rejects unsupported files", () => {
    expect(fileKindOf("sales.csv")).toBe("tabular");
    expect(fileKindOf("events.TSV")).toBe("tabular");
    expect(fileKindOf("users.json")).toBe("tabular");
    expect(fileKindOf("logs.ndjson")).toBe("tabular");
    expect(fileKindOf("app.sqlite")).toBe("sqlite");
    expect(fileKindOf("warehouse.DB")).toBe("sqlite");
    expect(fileKindOf("notes.txt")).toBeNull();
    expect(fileKindOf(".env")).toBeNull();
    expect(isSupportedDataFile("data/report.csv")).toBe(true);
    expect(isSupportedDataFile("script.ts")).toBe(false);
  });
});

describe("tableNameFromPath", () => {
  it("produces safe SQL identifiers from workspace paths", () => {
    expect(tableNameFromPath("data/sales.csv")).toBe("sales");
    expect(tableNameFromPath("data/sales-2.csv")).toBe("sales_2");
    expect(tableNameFromPath("imports/My Report (Q1).json")).toBe("my_report_q1");
    expect(tableNameFromPath("data/2026-revenue.csv")).toBe("t_2026_revenue");
    expect(tableNameFromPath("data/---.csv")).toBe("data");
  });
});

describe("starterCellSource", () => {
  it("generates sql.load + query + display.table starter code for .csv and .json", () => {
    expect(starterCellSource("data/sales.csv")).toBe(
      [
        'sql.load("sales", "data/sales.csv");',
        'const rows = sql`SELECT * FROM "sales" LIMIT 50`;',
        "display.table(rows);",
      ].join("\n"),
    );

    expect(starterCellSource("data/orders-2.json")).toBe(
      [
        'sql.load("orders_2", "data/orders-2.json");',
        'const rows = sql`SELECT * FROM "orders_2" LIMIT 50`;',
        "display.table(rows);",
      ].join("\n"),
    );

    expect(starterCellSource("data/metrics.tsv")).toContain(
      'sql.load("metrics", "data/metrics.tsv");',
    );
    expect(starterCellSource("data/events.ndjson")).toContain(
      'sql.load("events", "data/events.ndjson");',
    );
  });

  it("generates node:sqlite DatabaseSync table listing and preview starter code for .sqlite and .db", () => {
    const sqliteCode = starterCellSource("data/app.sqlite");
    expect(sqliteCode).toContain('import { DatabaseSync } from "node:sqlite";');
    expect(sqliteCode).toContain('new DatabaseSync("data/app.sqlite", { readOnly: true })');
    expect(sqliteCode).toContain("sqlite_master");
    expect(sqliteCode).toContain("display.table(rows);");
    expect(sqliteCode).toContain("db.close();");

    const dbCode = starterCellSource("data/local.db");
    expect(dbCode).toContain('new DatabaseSync("data/local.db", { readOnly: true })');
  });

  it("returns null for unsupported extensions", () => {
    expect(starterCellSource("data/readme.md")).toBeNull();
  });
});

describe("bytesToBase64", () => {
  it("encodes small and multi-chunk binary arrays accurately", () => {
    const text = new TextEncoder().encode("a,b\n1,2\n");
    expect(bytesToBase64(text)).toBe(Buffer.from("a,b\n1,2\n").toString("base64"));

    const large = new Uint8Array(70_000);
    for (let i = 0; i < large.length; i += 1) large[i] = i % 251;
    expect(bytesToBase64(large)).toBe(Buffer.from(large).toString("base64"));
  });
});

describe("useFileDrop", () => {
  it("uploads dropped .csv and .sqlite files, inserts starter server cells, selects, and runs them", async () => {
    const uploads: { readonly name: string; readonly contentBase64: string }[] = [];
    const addedSources: string[] = [];
    const ranCells: string[] = [];
    const selectedCells: string[] = [];
    const toasts: NewToast[] = [];
    let counter = 0;

    const drop = useFileDrop({
      off: () => false,
      uploadFile: (input) => {
        uploads.push(input);
        return Promise.resolve({ path: `data/${input.name}`, bytes: 12 });
      },
      addServerCell: (source) => {
        addedSources.push(source);
        counter += 1;
        return Promise.resolve(`c_00000${String(counter)}`);
      },
      runCell: (cell) => {
        ranCells.push(cell);
        return Promise.resolve();
      },
      selectCell: (cell) => {
        selectedCells.push(cell);
      },
      toast: (toast) => {
        toasts.push(toast);
      },
    });

    const csv = new File(["id,val\n1,10\n"], "sales.csv", { type: "text/csv" });
    const sqlite = new File([new Uint8Array([1, 2, 3, 4])], "store.sqlite", {
      type: "application/octet-stream",
    });

    await drop.handleFiles([csv, sqlite]);

    expect(uploads).toEqual([
      { name: "sales.csv", contentBase64: Buffer.from("id,val\n1,10\n").toString("base64") },
      { name: "store.sqlite", contentBase64: Buffer.from([1, 2, 3, 4]).toString("base64") },
    ]);
    expect(addedSources).toHaveLength(2);
    expect(addedSources[0]).toContain('sql.load("sales", "data/sales.csv");');
    expect(addedSources[1]).toContain('new DatabaseSync("data/store.sqlite", { readOnly: true })');
    expect(selectedCells).toEqual(["c_000001", "c_000002"]);
    expect(ranCells).toEqual(["c_000001", "c_000002"]);
    expect(toasts).toEqual([]);
    expect(drop.uploading.value).toBe(false);
  });

  it("shows a toast for unsupported or oversized files and ignores drops when off", async () => {
    const toasts: NewToast[] = [];
    let uploadCount = 0;
    let isOff = false;

    const drop = useFileDrop({
      off: () => isOff,
      uploadFile: () => {
        uploadCount += 1;
        return Promise.resolve({ path: "data/x.csv", bytes: 1 });
      },
      addServerCell: () => Promise.resolve("c_111111"),
      runCell: () => Promise.resolve(),
      selectCell: () => undefined,
      toast: (toast) => {
        toasts.push(toast);
      },
    });

    await drop.handleFiles([new File(["hi"], "notes.txt")]);
    expect(uploadCount).toBe(0);
    expect(toasts.at(-1)?.title).toBe("Unsupported file type");

    const huge = new File([""], "huge.csv");
    Object.defineProperty(huge, "size", { value: maxDropBytes + 1 });
    await drop.handleFiles([huge]);
    expect(uploadCount).toBe(0);
    expect(toasts.at(-1)?.title).toBe("huge.csv is too large");

    isOff = true;
    await drop.handleFiles([new File(["a,b\n1,2\n"], "ok.csv")]);
    expect(uploadCount).toBe(0);
  });
});
