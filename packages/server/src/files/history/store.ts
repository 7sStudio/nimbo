// The versions of a workspace's notebooks over its history file: written by the recorder, read by the history commands,
// and let go after the days and past the size the settings allow, the oldest first. The newest version of a notebook
// that still exists always stays: what the next one is compared with.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { SQLOutputValue } from "node:sqlite";
import { deflateRawSync, inflateRawSync } from "node:zlib";

import type { CellId, HistoryChange, HistoryKind } from "@jsnb/core";
import { cellName, CellType, firstLine, HistoryKind as Kind, textDiff, textHash } from "@jsnb/core";

import type { Database, Row } from "./database.js";
import type { Secrets } from "./secretText.js";
import { withoutSecrets, withSecrets } from "./secretText.js";

/** A cell as history keeps it: its code and what the file says of it, never its runs. */
export type HistoryCell = {
  readonly id: CellId;
  readonly type: CellType;
  readonly source: string;
  readonly title: string | undefined;
  readonly manual: boolean;
};

/** How much of a cell's code can be read back: all, with a secret masked, or none (over the size kept). */
type TextForm = "whole" | "masked" | "large";

/** A cell read back: `stamp` is the textHash of its code as it was, whatever `source` still holds. */
export type StoredCell = HistoryCell & { readonly stamp: string; readonly form: TextForm };

export type Author = {
  readonly by: "user" | "agent" | "external";
  readonly agent?: string | undefined;
  readonly run?: string | undefined;
  readonly prompt?: string | undefined;
};

export type VersionInput = {
  readonly at: string;
  readonly kind: HistoryKind;
  readonly author: Author;
  /** The version a restore brought back. */
  readonly from?: number | undefined;
  readonly cells: readonly HistoryCell[];
  /** The cells of the version before; null when there is none. */
  readonly before: readonly HistoryCell[] | null;
};

export type StoredVersion = {
  readonly id: number;
  readonly notebook: number;
  readonly at: string;
  readonly kind: HistoryKind;
  readonly author: Author;
  readonly from: number | undefined;
  readonly moved: boolean;
};

export type StoredNotebook = {
  readonly id: number;
  readonly path: string;
  /** When nimbo deleted it; undefined for one that was not, its file there or not. */
  readonly deleted: string | undefined;
};

export type Limits = { readonly days: number; readonly bytes: number };

/** Over this many characters a cell is data, not code: its change is kept, its text is not. */
const maxText = 1024 * 1024;

const str = (value: SQLOutputValue | undefined): string => (typeof value === "string" ? value : "");
const int = (value: SQLOutputValue | undefined): number => Number(value ?? 0);
const optional = (value: SQLOutputValue | undefined): string | undefined =>
  typeof value === "string" ? value : undefined;

const keyOf = (form: number, stamp: string, kept: string): Buffer =>
  createHash("sha256")
    .update(`${String(form)}${stamp}${kept}`)
    .digest();

const inflate = (body: SQLOutputValue | undefined): string =>
  body instanceof Uint8Array ? inflateRawSync(body).toString("utf8") : "";

const versionOf = (row: Row): StoredVersion => ({
  id: int(row.id),
  notebook: int(row.notebook),
  at: str(row.at),
  kind: Kind.catch("edit").parse(row.kind),
  author: {
    by: row.by === "agent" || row.by === "external" ? row.by : "user",
    agent: optional(row.agent),
    run: optional(row.run),
    prompt: optional(row.prompt),
  },
  from: row.source === null ? undefined : int(row.source),
  moved: int(row.moved) === 1,
});

/** The form column: the text is there, or was too large to keep. */
const large = 1;

/** The name a list shows for the cell: as its header, else the first line of code that names nothing. */
function nameOf(cell: HistoryCell, source: string): string {
  const meta = cell.title === undefined ? {} : { title: cell.title };
  return (
    cellName({ type: cell.type, source, meta }, undefined, []) || firstLine(source).slice(0, 60)
  );
}

const sameCell = (a: HistoryCell, b: HistoryCell): boolean =>
  a.source === b.source && a.type === b.type && a.title === b.title && a.manual === b.manual;

export const sameCells = (a: readonly HistoryCell[], b: readonly HistoryCell[]): boolean =>
  a.length === b.length &&
  a.every((cell, at) => {
    const other = b[at];
    return other?.id === cell.id && sameCell(cell, other);
  });

export type HistoryStore = ReturnType<typeof createStore>;

/** The store over `db` of the workspace at `root`; no secret of `.env` is written to it. */
export function createStore(
  db: Database,
  { root, secrets }: { readonly root: string; readonly secrets: Secrets },
) {
  const { redact } = secrets;
  const cellOf = (row: Row): StoredCell => {
    const stamp = str(row.stamp);
    const text = withSecrets(inflate(row.body), stamp, secrets.values());
    return {
      id: str(row.cell),
      type: CellType.catch("server").parse(row.type),
      source: text.source,
      title: optional(row.title),
      manual: int(row.manual) === 1,
      stamp,
      form: int(row.form) === large ? "large" : text.whole ? "whole" : "masked",
    };
  };

  /** The row of `source`, made when no cell had that code yet. */
  const textId = (source: string): number => {
    const stamp = textHash(source);
    const form = source.length > maxText ? large : 0;
    const kept = form === large ? "" : withoutSecrets(source, secrets).body;
    const key = keyOf(form, stamp, kept);
    const known = db.get("SELECT id FROM text WHERE key = ?", key);
    if (known !== undefined) return int(known.id);
    return db.run(
      "INSERT INTO text (key, stamp, form, body) VALUES (?, ?, ?, ?)",
      key,
      stamp,
      form,
      deflateRawSync(kept),
    );
  };

  const hideInText = (row: Row): void => {
    const body = inflate(row.body);
    if (redact(body) === body) return;
    const [stamp, form, id] = [str(row.stamp), int(row.form), int(row.id)];
    const text = withSecrets(body, stamp, secrets.values());
    const kept = text.whole ? withoutSecrets(text.source, secrets).body : redact(body);
    const key = keyOf(form, stamp, kept);
    const known = db.get("SELECT id FROM text WHERE key = ? AND id <> ?", key, id);
    if (known === undefined) {
      db.run("UPDATE text SET key = ?, body = ? WHERE id = ?", key, deflateRawSync(kept), id);
      return;
    }
    db.run("UPDATE cell SET text = ? WHERE text = ?", int(known.id), id);
    db.run("UPDATE change SET text = ? WHERE text = ?", int(known.id), id);
    db.run("DELETE FROM text WHERE id = ?", id);
  };

  const hideInWords = (): void => {
    for (const row of db.all("SELECT DISTINCT name FROM change")) {
      const name = str(row.name);
      if (redact(name) !== name)
        db.run("UPDATE change SET name = ? WHERE name = ?", redact(name), name);
    }
    for (const row of db.all("SELECT DISTINCT prompt FROM version WHERE prompt IS NOT NULL")) {
      const prompt = str(row.prompt);
      if (redact(prompt) !== prompt)
        db.run("UPDATE version SET prompt = ? WHERE prompt = ?", redact(prompt), prompt);
    }
  };

  const dropUnused = (ids: Iterable<number>): void => {
    for (const id of ids)
      db.run(
        "DELETE FROM text WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM cell WHERE text = ?1) AND NOT EXISTS (SELECT 1 FROM change WHERE text = ?1)",
        id,
      );
  };

  const textsOf = (version: number): Set<number> =>
    new Set(
      db
        .all(
          "SELECT text FROM cell WHERE version = ?1 UNION SELECT text FROM change WHERE version = ?1",
          version,
        )
        .map((row) => int(row.text)),
    );

  const dropVersionRows = (version: number): void => {
    db.run("DELETE FROM cell WHERE version = ?", version);
    db.run("DELETE FROM change WHERE version = ?", version);
  };

  const writeCells = (version: number, { cells, before }: VersionInput): void => {
    const old = new Map((before ?? []).map((cell) => [cell.id, cell]));
    const ids = new Map<string, number>();
    const text = (source: string): number => {
      const known = ids.get(source) ?? textId(source);
      ids.set(source, known);
      return known;
    };
    const change = (
      kind: HistoryChange["change"],
      cell: HistoryCell,
      was: string | null,
      now: string | null,
    ) => {
      const lines = textDiff(was, now);
      db.run(
        "INSERT INTO change VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        version,
        cell.id,
        kind,
        cell.type,
        text(cell.source),
        nameOf(cell, cell.source.length > maxText ? "" : redact(cell.source)),
        lines.added,
        lines.removed,
      );
    };
    cells.forEach((cell, place) => {
      db.run(
        "INSERT INTO cell VALUES (?, ?, ?, ?, ?, ?, ?)",
        version,
        place,
        cell.id,
        cell.type,
        text(cell.source),
        cell.title ?? null,
        cell.manual ? 1 : 0,
      );
      const was = old.get(cell.id);
      old.delete(cell.id);
      if (was === undefined) change("added", cell, null, cell.source);
      else if (!sameCell(was, cell)) change("edited", cell, was.source, cell.source);
    });
    for (const cell of old.values()) change("deleted", cell, cell.source, null);
  };

  /** Whether the cells both versions have changed places. */
  const movedIn = ({ cells, before }: VersionInput): boolean => {
    const now = new Set(cells.map((cell) => cell.id));
    const was = new Set((before ?? []).map((cell) => cell.id));
    const kept = (before ?? []).filter((cell) => now.has(cell.id)).map((cell) => cell.id);
    return (
      kept.join() !==
      cells
        .filter((cell) => was.has(cell.id))
        .map((cell) => cell.id)
        .join()
    );
  };

  const readVersion = (notebook: number, id: number): StoredVersion | undefined => {
    const row = db.get("SELECT * FROM version WHERE id = ? AND notebook = ?", id, notebook);
    return row === undefined ? undefined : versionOf(row);
  };

  const latest = (notebook: number): StoredVersion | undefined => {
    const row = db.get(
      "SELECT * FROM version WHERE notebook = ? ORDER BY id DESC LIMIT 1",
      notebook,
    );
    return row === undefined ? undefined : versionOf(row);
  };

  const cellsOf = (version: number): readonly StoredCell[] =>
    db
      .all(
        "SELECT cell.*, stamp, form, body FROM cell JOIN text ON text.id = cell.text WHERE version = ? ORDER BY place",
        version,
      )
      .map(cellOf);

  const fileThere = (path: string): boolean => existsSync(join(root, ...path.split("/")));

  const dropVersions = (ids: readonly number[]): void => {
    for (const id of ids) {
      dropVersionRows(id);
      db.run("DELETE FROM version WHERE id = ?", id);
    }
  };
  const dropNotebook = (id: number): void => {
    dropVersions(db.all("SELECT id FROM version WHERE notebook = ?", id).map((row) => int(row.id)));
    db.run("DELETE FROM notebook WHERE id = ?", id);
  };
  const dropAllUnused = (): void => {
    db.run(
      "DELETE FROM text WHERE id NOT IN (SELECT text FROM cell) AND id NOT IN (SELECT text FROM change)",
    );
  };

  /** The versions that may go: not the newest of a notebook that still exists. */
  const spare =
    "SELECT id FROM version AS each WHERE id < (SELECT max(id) FROM version WHERE notebook = each.notebook)";

  const all = (): readonly StoredNotebook[] =>
    db.all("SELECT * FROM notebook ORDER BY id").map((row) => ({
      id: int(row.id),
      path: str(row.path),
      deleted: optional(row.deleted),
    }));

  return {
    /** The row of the notebook at `path` now; undefined when history has none. */
    find: (path: string): number | undefined => {
      const row = db.get(
        "SELECT id FROM notebook WHERE path = ? AND deleted IS NULL ORDER BY id DESC LIMIT 1",
        path,
      );
      return row === undefined ? undefined : int(row.id);
    },
    add: (path: string): number => db.run("INSERT INTO notebook (path) VALUES (?)", path),
    notebook: (id: number): StoredNotebook | undefined => all().find((each) => each.id === id),
    /** The notebook moved to `path`; one deleted outside nimbo that history had there counts as deleted. */
    move: (id: number, path: string, at: string): void => {
      db.atomic(() => {
        db.run(
          "UPDATE notebook SET deleted = ? WHERE path = ? AND deleted IS NULL AND id <> ?",
          at,
          path,
          id,
        );
        db.run("UPDATE notebook SET path = ?, deleted = NULL WHERE id = ?", path, id);
      });
    },
    markDeleted: (id: number, at: string): void => {
      db.run("UPDATE notebook SET deleted = ? WHERE id = ?", at, id);
    },
    /** The notebooks with no file any more: deleted by nimbo, or gone from where they were. */
    gone: (): readonly StoredNotebook[] =>
      all().filter((each) => each.deleted !== undefined || !fileThere(each.path)),

    latest,
    version: readVersion,
    cells: cellsOf,
    /** The id of the version before `id`, null when it is the oldest kept. */
    previous: (notebook: number, id: number): number | null => {
      const row = db.get(
        "SELECT max(id) AS id FROM version WHERE notebook = ? AND id < ?",
        notebook,
        id,
      );
      return typeof row?.id === "number" ? row.id : null;
    },
    changes: (version: number): readonly HistoryChange[] =>
      db
        .all(
          "SELECT change.* FROM change LEFT JOIN cell ON cell.version = change.version AND cell.cell = change.cell WHERE change.version = ? ORDER BY place IS NULL, place",
          version,
        )
        .map((row) => ({
          cell: str(row.cell),
          change: row.change === "added" || row.change === "deleted" ? row.change : "edited",
          type: CellType.catch("server").parse(row.type),
          name: str(row.name),
          added: int(row.added),
          removed: int(row.removed),
        })),
    /** The versions before `before`, the latest first, that `accept` takes, at most `limit`. */
    list: (
      notebook: number,
      options: {
        readonly before?: number | undefined;
        readonly cell?: string | undefined;
        readonly limit: number;
      },
      accept: (version: number) => boolean = () => true,
    ): readonly StoredVersion[] => {
      const found: StoredVersion[] = [];
      let before = options.before ?? Number.MAX_SAFE_INTEGER;
      const sql =
        options.cell === undefined
          ? "SELECT * FROM version WHERE notebook = ? AND id < ? ORDER BY id DESC LIMIT 200"
          : "SELECT * FROM version WHERE notebook = ? AND id < ? AND id IN (SELECT version FROM change WHERE cell = ?) ORDER BY id DESC LIMIT 200";
      for (;;) {
        const rows = db.all(
          sql,
          notebook,
          before,
          ...(options.cell === undefined ? [] : [options.cell]),
        );
        for (const row of rows) {
          const version = versionOf(row);
          before = version.id;
          if (accept(version.id)) found.push(version);
          if (found.length >= options.limit) return found;
        }
        if (rows.length < 200) return found;
      }
    },
    /** A test for the versions that wrote or deleted a cell holding `query`, whatever its case; `cell` alone when given. */
    holding: (query: string, cell?: string): ((version: number) => boolean) => {
      const needle = query.toLowerCase();
      const known = new Map<number, boolean>();
      const holds = (row: Row): boolean => {
        const id = int(row.text);
        const has =
          known.get(id) ??
          inflate(db.get("SELECT body FROM text WHERE id = ?", id)?.body)
            .toLowerCase()
            .includes(needle);
        known.set(id, has);
        return has;
      };
      return (version) =>
        db
          .all("SELECT text, name, cell FROM change WHERE version = ?", version)
          .filter((row) => cell === undefined || row.cell === cell)
          .some((row) => str(row.name).toLowerCase().includes(needle) || holds(row));
    },
    /** The deletions of the notebook's cells, the latest first, each with the code the cell had. */
    deletions: (
      notebook: number,
    ): readonly {
      readonly version: StoredVersion;
      readonly cell: string;
      readonly type: CellType;
      readonly name: string;
      readonly source: string;
    }[] =>
      db
        .all(
          "SELECT version.*, change.cell, change.type, change.name, stamp, body FROM change JOIN version ON version.id = change.version JOIN text ON text.id = change.text WHERE notebook = ? AND change = 'deleted' ORDER BY version.id DESC LIMIT 1000",
          notebook,
        )
        .map((row) => ({
          version: versionOf(row),
          cell: str(row.cell),
          type: CellType.catch("server").parse(row.type),
          name: str(row.name),
          source: withSecrets(inflate(row.body), str(row.stamp), {}).source,
        })),
    /** The versions a chat turn made, the first first. */
    ofRun: (notebook: number, run: string): readonly StoredVersion[] =>
      db
        .all("SELECT * FROM version WHERE run = ? AND notebook = ? ORDER BY id", run, notebook)
        .map(versionOf),
    /** The versions after `id`, the first first. */
    after: (notebook: number, id: number): readonly StoredVersion[] =>
      db
        .all("SELECT * FROM version WHERE notebook = ? AND id > ? ORDER BY id", notebook, id)
        .map(versionOf),

    /** Adds a version, or writes `replaces` again; answers its id. */
    write: (notebook: number, input: VersionInput, replaces?: number): number =>
      db.atomic(() => {
        const { author } = input;
        const moved = movedIn(input) ? 1 : 0;
        if (replaces === undefined) {
          const id = db.run(
            "INSERT INTO version (notebook, at, kind, by, agent, run, prompt, source, moved) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            notebook,
            input.at,
            input.kind,
            author.by,
            author.agent ?? null,
            author.run ?? null,
            author.prompt === undefined ? null : redact(author.prompt).slice(0, 500),
            input.from ?? null,
            moved,
          );
          writeCells(id, input);
          return id;
        }
        const old = textsOf(replaces);
        dropVersionRows(replaces);
        db.run("UPDATE version SET at = ?, moved = ? WHERE id = ?", input.at, moved, replaces);
        writeCells(replaces, input);
        const now = textsOf(replaces);
        dropUnused([...old].filter((id) => !now.has(id)));
        return replaces;
      }),
    /** Takes a version away: what it changed is back as it was. */
    drop: (version: number): void => {
      db.atomic(() => {
        const old = textsOf(version);
        dropVersions([version]);
        dropUnused(old);
      });
    },
    /** Erases a notebook and its versions. */
    erase: (notebook: number): void => {
      db.atomic(() => {
        dropNotebook(notebook);
        dropAllUnused();
      });
      db.shrink();
    },
    /** Lets go of what is past `limits` at `now`; answers how many versions went. */
    prune: (limits: Limits, now: Date): number => {
      const oldest = new Date(now.getTime() - limits.days * 86_400_000).toISOString();
      let dropped = 0;
      const drop = (rows: readonly Row[]): void => {
        dropVersions(rows.map((row) => int(row.id)));
        dropped += rows.length;
      };
      db.atomic(() => {
        for (const each of all()) {
          const last = latest(each.id);
          const until = each.deleted ?? (fileThere(each.path) ? undefined : last?.at);
          if (
            last === undefined ? each.deleted !== undefined : until !== undefined && until < oldest
          )
            dropNotebook(each.id);
        }
        drop(db.all(`${spare} AND at < ?`, oldest));
        dropAllUnused();
      });
      // a tenth at a time, down to nine tenths of the limit, so the next writes do not prune again at once
      const until = db.size() > limits.bytes ? limits.bytes * 0.9 : Number.POSITIVE_INFINITY;
      while (db.size() > until) {
        const rows = db.all(`${spare} ORDER BY id LIMIT 1 + (SELECT count(*) FROM version) / 10`);
        if (rows.length === 0) break;
        db.atomic(() => {
          drop(rows);
          dropAllUnused();
        });
      }
      db.shrink();
      return dropped;
    },
    /** Takes the secrets `.env` holds now out of `count` texts after `from`, and with the first of them out of the
     * names and prompts; answers where to go on, null at the end. */
    hideSecrets: (from: number, count: number): number | null =>
      db.atomic(() => {
        if (from === 0) hideInWords();
        const rows = db.all(
          "SELECT id, stamp, form, body FROM text WHERE id > ? ORDER BY id LIMIT ?",
          from,
          count,
        );
        for (const row of rows) hideInText(row);
        return rows.length < count ? null : int(rows.at(-1)?.id);
      }),
    size: () => db.size(),
    close: () => {
      db.close();
    },
  };
}
