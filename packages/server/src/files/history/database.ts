// The history file of one workspace: a SQLite database in the user's data folder, outside the workspace so that `git
// clean`, a deleted folder or a shared copy of the project never takes it along. Readable by its owner alone, what is
// deleted overwritten, its free pages given back to the disk. A file SQLite cannot read is set aside and a new one made.
import { closeSync, existsSync, mkdirSync, openSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import type * as Sqlite from "node:sqlite";
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from "node:sqlite";

export type Row = Record<string, SQLOutputValue>;

export type Database = {
  readonly all: (sql: string, ...values: readonly SQLInputValue[]) => readonly Row[];
  readonly get: (sql: string, ...values: readonly SQLInputValue[]) => Row | undefined;
  /** Answers the id of the row an INSERT made. */
  readonly run: (sql: string, ...values: readonly SQLInputValue[]) => number;
  /** All of `work`'s writes, or none when it throws. */
  readonly atomic: <T>(work: () => T) => T;
  /** The bytes its data takes, free pages left out. */
  readonly size: () => number;
  /** Gives the free pages back to the disk. */
  readonly shrink: () => void;
  readonly close: () => void;
};

const schemaVersion = 1;

// cell: each version's cells in order. change: what a version did, kept with the code it left (a deleted cell's last),
// so a cell's own history and the deleted cells read without comparing versions. text: each code once, compressed;
// stamp is its textHash as the user wrote it, also when the text kept has a secret masked.
const schema = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE notebook (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL, deleted TEXT);
CREATE INDEX notebook_path ON notebook (path);
CREATE TABLE text (
  id INTEGER PRIMARY KEY, key BLOB NOT NULL UNIQUE, stamp TEXT NOT NULL, form INTEGER NOT NULL, body BLOB NOT NULL
);
CREATE TABLE version (
  id INTEGER PRIMARY KEY AUTOINCREMENT, notebook INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL,
  by TEXT NOT NULL, agent TEXT, run TEXT, prompt TEXT, source INTEGER, moved INTEGER NOT NULL
);
CREATE INDEX version_notebook ON version (notebook, id);
CREATE INDEX version_run ON version (run) WHERE run IS NOT NULL;
CREATE TABLE cell (
  version INTEGER NOT NULL, place INTEGER NOT NULL, cell TEXT NOT NULL, type TEXT NOT NULL, text INTEGER NOT NULL,
  title TEXT, manual INTEGER NOT NULL, PRIMARY KEY (version, place)
) WITHOUT ROWID;
CREATE TABLE change (
  version INTEGER NOT NULL, cell TEXT NOT NULL, change TEXT NOT NULL, type TEXT NOT NULL, text INTEGER NOT NULL,
  name TEXT NOT NULL, added INTEGER NOT NULL, removed INTEGER NOT NULL, PRIMARY KEY (version, cell)
) WITHOUT ROWID;
CREATE INDEX change_cell ON change (cell, version);
PRAGMA user_version = ${String(schemaVersion)};
`;

/** Whether a text is still used is asked at every write: without these each answer reads every version. */
const indexes = `
CREATE INDEX IF NOT EXISTS cell_text ON cell (text);
CREATE INDEX IF NOT EXISTS change_text ON change (text);
`;

/** node:sqlite says once per process that it is experimental on the Node releases before it settled; a daemon's user has
 * no use for that line. */
async function loadSqlite(): Promise<typeof Sqlite> {
  const emitWarning = process.emitWarning.bind(process);
  process.emitWarning = () => undefined;
  try {
    return await import("node:sqlite");
  } finally {
    process.emitWarning = emitWarning;
  }
}

const numberOf = (value: SQLOutputValue | undefined): number => Number(value ?? 0);

function wrap(db: DatabaseSync): Database {
  const statements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  const prepared = (sql: string) => {
    const known = statements.get(sql) ?? db.prepare(sql);
    statements.set(sql, known);
    return known;
  };
  let depth = 0;
  const pragma = (name: string): number =>
    numberOf(Object.values(prepared(`PRAGMA ${name}`).get() ?? {})[0]);
  return {
    all: (sql, ...values) => prepared(sql).all(...values),
    get: (sql, ...values) => prepared(sql).get(...values),
    run: (sql, ...values) => Number(prepared(sql).run(...values).lastInsertRowid),
    atomic: (work) => {
      if (depth > 0) return work();
      db.exec("BEGIN IMMEDIATE");
      depth += 1;
      try {
        const done = work();
        db.exec("COMMIT");
        return done;
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      } finally {
        depth -= 1;
      }
    },
    size: () => (pragma("page_count") - pragma("freelist_count")) * pragma("page_size"),
    shrink: () => {
      db.exec("PRAGMA incremental_vacuum");
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    },
    close: () => {
      statements.clear();
      if (db.isOpen) db.close();
    },
  };
}

/** The files SQLite keeps beside a database while it is open or after a crash. */
const companions = ["", "-wal", "-shm"] as const;

/** Moves a database that no one has open. */
export function moveDatabase(from: string, to: string): void {
  for (const suffix of companions)
    if (existsSync(from + suffix)) renameSync(from + suffix, to + suffix);
}

function connect(sqlite: typeof Sqlite, path: string): Database {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, "a", 0o600)); // SQLite would make it readable by others; -wal and -shm take its mode
  const db = new sqlite.DatabaseSync(path, { timeout: 2000 });
  try {
    db.exec("PRAGMA auto_vacuum = INCREMENTAL");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("PRAGMA secure_delete = ON");
    db.exec("PRAGMA journal_size_limit = 4194304");
    const version = numberOf(db.prepare("PRAGMA user_version").get()?.user_version);
    if (version > schemaVersion) throw new NewerHistory(path);
    if (version === 0) db.exec(`BEGIN; ${schema} COMMIT;`);
    db.exec(indexes);
    return wrap(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

/** The file was written by a later nimbo: left alone. */
class NewerHistory extends Error {
  constructor(path: string) {
    super(`${path} was written by a newer version of nimbo`);
    this.name = "NewerHistory";
  }
}

/** SQLITE_CORRUPT and SQLITE_NOTADB: the file is no database, whatever else is right. */
const isBroken = (error: unknown): boolean =>
  error instanceof Error && [11, 26].includes(Number(Reflect.get(error, "errcode")) & 0xff);

/** Opens the database at `path`, made when missing; `setAside` hears where a broken one went. */
export async function openDatabase(
  path: string,
  setAside: (to: string, error: unknown) => void = () => undefined,
): Promise<Database> {
  const sqlite = await loadSqlite();
  try {
    return connect(sqlite, path);
  } catch (error) {
    if (!isBroken(error)) throw error;
    const aside = `${path}.broken-${new Date().toISOString().replace(/[:.]/gu, "-")}`;
    moveDatabase(path, aside);
    setAside(aside, error);
    return connect(sqlite, path);
  }
}
