// Local history: every open notebook's changes recorded (recorder.ts) into the workspace's history file, and what the
// history commands answer from it. Nothing here ever fails an edit: a history that cannot be opened or written is
// logged, and its commands say so.
import type {
  CellId,
  DeletedCell,
  DeletedNotebook,
  DiffRow,
  DocumentCell,
  HistoryVersion,
  IdGenerator,
  NotebookDiff,
  Settings,
} from "@jsnb/core";
import {
  diffNotebooks,
  HistoryUnavailable,
  InvalidParams,
  NotebookNotFound,
  statsOf,
  textHash,
  VersionNotFound,
} from "@jsnb/core";

import type { EventBus } from "../../events/bus.js";
import type { Log } from "../../events/log.js";
import { openPlace } from "../../files/history/place.js";
import type { Secrets } from "../../files/history/secretText.js";
import type {
  HistoryCell,
  HistoryStore,
  Limits,
  StoredCell,
  StoredVersion,
} from "../../files/history/store.js";
import { createStore } from "../../files/history/store.js";
import { notebookPath, readNotebook } from "../../files/notebooks/notebookFile.js";
import { onTouch } from "../session/changes.js";
import { withoutSources } from "../session/diffDisk.js";
import { loadDocument } from "../session/fileForm.js";
import type { Editor } from "../session/provenance.js";
import type { CellRecord } from "../session/records.js";
import type { Session } from "../session/session.js";
import type { Group, Recorder, Timing, Turn } from "./recorder.js";
import { createRecorder, defaultTiming } from "./recorder.js";
import type { Restored } from "./restore.js";
import { restoreCells } from "./restore.js";
import { writeReturned } from "./returnNotebook.js";

export type { HistoryStore, StoredCell } from "../../files/history/store.js";

export type HistoryOptions = {
  /** Where the history files live, outside every workspace. */
  readonly dir: string;
  readonly root: string;
  readonly jsnbDir: string;
  readonly bus: EventBus;
  readonly log: Log;
  readonly now: () => Date;
  readonly ids: IdGenerator;
  readonly settings: () => Settings;
  readonly secrets: Secrets;
  readonly timing?: Timing;
};

const historyCell = ({ id, type, source, meta }: CellRecord): HistoryCell => ({
  id,
  type,
  source,
  title: meta.title,
  manual: meta.manual === true,
});

const documentCell = ({ id, type, source, title, manual }: HistoryCell): DocumentCell => ({
  id,
  type,
  source,
  meta: { ...(title === undefined ? {} : { title }), ...(manual ? { manual } : {}) },
  extra: {},
});

const documentOf = (cells: readonly HistoryCell[]) => ({
  version: 1,
  cells: cells.map(documentCell),
  extra: {},
});

/** Whether `stored` is the notebook `cells` are, told by the code as it was written, masked since or not. */
const isStored = (stored: readonly StoredCell[], cells: readonly HistoryCell[]): boolean =>
  stored.length === cells.length &&
  stored.every((was, at) => {
    const cell = cells[at];
    return (
      was.id === cell?.id &&
      was.type === cell.type &&
      was.title === cell.title &&
      was.manual === cell.manual &&
      was.stamp === textHash(cell.source)
    );
  });

/** A side's cell: one over history's size has no code, only the stamp of what it was. */
type Side = HistoryCell & Partial<Pick<StoredCell, "stamp" | "form">>;

/** `row` without a line diff where a side's code was too large to keep: it says so, and whether the code changed. */
function withLarge(
  row: DiffRow,
  was: ReadonlyMap<string, Side>,
  is: ReadonlyMap<string, Side>,
): DiffRow {
  const before = row.before === undefined ? undefined : was.get(row.before.id);
  const after = row.after === undefined ? undefined : is.get(row.after.id);
  if (before?.form !== "large" && after?.form !== "large") return row;
  const changes = { ...row.changes, source: undefined };
  const stamp = (side: Side | undefined) => side && (side.stamp ?? textHash(side.source));
  const paired = row.status === "modified" || row.status === "unchanged";
  const changed =
    changes.type !== undefined || changes.meta !== undefined || stamp(before) !== stamp(after);
  return {
    ...row,
    status: paired ? (changed ? "modified" : "unchanged") : row.status,
    ...(row.before && before?.form === "large" ? { before: { ...row.before, large: true } } : {}),
    ...(row.after && after?.form === "large" ? { after: { ...row.after, large: true } } : {}),
    changes,
  };
}

const hourMs = 3_600_000;
/** How often `.env` is looked at for new secrets. */
const secretsMs = 5000;

export type History = ReturnType<typeof createHistory>;

function createHistory(options: HistoryOptions, opened: HistoryStore | undefined) {
  const { bus, log, now } = options;
  const recorders = new Map<Session, { readonly recorder: Recorder; readonly stop: () => void }>();
  const enabled = (): boolean => options.settings()["history.enabled"];
  const at = (): string => now().toISOString();

  const usable = (): HistoryStore => {
    if (opened === undefined) throw new HistoryUnavailable({ path: options.dir });
    return opened;
  };
  /** `work`, whose failure is history's own: logged, never its caller's. */
  const quietly = <T>(what: string, work: (store: HistoryStore) => T): T | undefined => {
    if (opened === undefined) return undefined;
    try {
      return work(opened);
    } catch (error) {
      log.warn({ err: error }, `local history could not ${what}`);
      return undefined;
    }
  };

  const limits = (): Limits => ({
    days: options.settings()["history.keepDays"],
    bytes: options.settings()["history.maxMegabytes"] * 1024 * 1024,
  });
  let written = 0;
  const prune = (): void => {
    written = 0;
    quietly("let go of its old versions", (store) => {
      const dropped = store.prune(limits(), now());
      if (dropped > 0) log.info({ dropped }, "local history let go of its oldest versions");
    });
  };

  /** The `.env` whose secrets the kept code was last looked through for. */
  let looked: string | undefined;
  let looking = false;
  /** A value typed into a cell, then moved to `.env`, is a secret from then on in the older versions too. A part of
   * the texts at a time, so nothing waits for it. */
  const hideNewSecrets = (): void => {
    const now = JSON.stringify(options.secrets.values());
    if (opened === undefined || looking || now === looked) return;
    looked = now;
    looking = true;
    const step = (from: number): void => {
      const next = quietly("hide the secrets new to .env", (store) => store.hideSecrets(from, 200));
      if (next !== undefined && next !== null && !closed) setImmediate(step, next);
      else looking = false;
    };
    step(0);
  };
  let closed = false;
  const secretsTimer = setInterval(hideNewSecrets, secretsMs);
  secretsTimer.unref();
  const timer = setInterval(prune, hourMs);
  timer.unref();

  const recorderOf = (ref: string): Recorder | undefined =>
    [...recorders].find(([session]) => session.ref === ref)?.[1].recorder;

  /** A notebook with no file any more that `cells` are most of: moved while no one looked. */
  const movedHere = (
    store: HistoryStore,
    ref: string,
    cells: readonly HistoryCell[],
  ): number | undefined => {
    if (cells.length === 0) return undefined;
    const ids = new Set(cells.map((cell) => cell.id));
    return store.gone().findLast((each) => {
      if (each.deleted !== undefined && each.path !== ref) return false; // it can still come back as itself
      const last = store.latest(each.id);
      const was = last === undefined ? [] : store.cells(last.id);
      const shared = was.filter((cell) => ids.has(cell.id)).length;
      return shared > 0 && shared * 2 >= Math.max(was.length, cells.length);
    })?.id;
  };

  const rowOf = (store: HistoryStore, ref: string, cells: readonly HistoryCell[]): number => {
    const known = store.find(ref);
    if (known !== undefined) return known;
    const moved = movedHere(store, ref, cells);
    if (moved === undefined) return store.add(ref);
    store.move(moved, ref, at());
    return moved;
  };

  /** Writes what the file holds when it is not what history last saw of it. */
  const catchUp = (
    store: HistoryStore,
    ref: string,
    cells: readonly HistoryCell[],
  ): number | null => {
    const known = store.find(ref) ?? movedHere(store, ref, cells);
    if (known === undefined && cells.length === 0) return null;
    const notebook = rowOf(store, ref, cells);
    const last = store.latest(notebook);
    const was = last === undefined ? undefined : store.cells(last.id);
    if (was !== undefined && isStored(was, cells)) return notebook;
    // a cell history kept masked is the same cell while its stamp says so
    const here = new Map(cells.map((cell) => [cell.id, cell]));
    const before = was?.map((cell) => {
      const same = here.get(cell.id);
      return same !== undefined && textHash(same.source) === cell.stamp
        ? { ...cell, source: same.source }
        : cell;
    });
    store.write(notebook, {
      at: at(),
      kind: was === undefined ? "first" : "edit",
      author: { by: "external" },
      cells,
      before: before ?? null,
    });
    return notebook;
  };

  const attach = (session: Session): void => {
    if (opened === undefined) return;
    const store = opened;
    const cells = (): readonly HistoryCell[] => session.context.cells.list().map(historyCell);
    const start = cells();
    const known = quietly("record the notebook as it was opened", () =>
      enabled() ? catchUp(store, session.ref, start) : (store.find(session.ref) ?? null),
    );
    const last = known === undefined || known === null ? undefined : store.latest(known);
    const recorder = createRecorder(
      {
        store,
        notebook: () => rowOf(store, session.ref, cells()),
        cells,
        now,
        timing: options.timing ?? defaultTiming,
        enabled,
        wrote: (latest) => {
          written += 1;
          bus.emit(session.ref, "history.changed", { latest });
          if (written >= 200) prune();
        },
        failed: (error) => {
          log.warn(
            { err: error, notebook: session.ref },
            "local history could not record a change",
          );
        },
      },
      last === undefined ? null : enabled() ? start : store.cells(last.id),
    );
    recorders.set(session, { recorder, stop: onTouch(session.context, recorder.touch) });
  };

  const stopListening = bus.listen((event) => {
    if (event.type === "notebook.moved") moved(event.data.path, event.data.to);
    if (event.type !== "notebook.closed") return;
    for (const [session, { recorder, stop }] of recorders) {
      if (session.ref !== event.notebook) continue;
      stop();
      recorders.delete(session);
      recorder.end();
    }
  });
  const moved = (from: string, to: string): void => {
    if (from === to) return;
    quietly("follow the notebook to its new name", (store) => {
      const id = store.find(from);
      if (id !== undefined) store.move(id, to, at());
    });
  };

  /** The cells of the notebook as it is: its session's, else its file's, else none. */
  const cellsNow = async (ref: string): Promise<readonly HistoryCell[]> => {
    const open = [...recorders.keys()].find((session) => session.ref === ref);
    if (open !== undefined) return open.context.cells.list().map(historyCell);
    const read = await readNotebook(await notebookPath(options.root, ref));
    if (read.kind === "missing") return [];
    return loadDocument(read.text, ref, options.ids).records.map(historyCell);
  };

  /** The notebook's row in history, what is not written yet written; undefined when it has none. `settled` ends the
   * version under way, so its number keeps meaning what the caller read; the page, which reads again after every
   * change, would end one at each pause. */
  const rowNow = async (ref: string, settled = true): Promise<number | undefined> => {
    const store = usable();
    const recorder = recorderOf(ref);
    if (settled) recorder?.end();
    else recorder?.write();
    const known = store.find(ref);
    if (known !== undefined) return known;
    const read = await readNotebook(await notebookPath(options.root, ref));
    if (read.kind === "missing") throw new NotebookNotFound({ path: ref });
    return undefined;
  };

  const versionIn = (notebook: number | undefined, id: number): StoredVersion => {
    const found = notebook === undefined ? undefined : usable().version(notebook, id);
    if (found === undefined) throw new VersionNotFound({ version: id });
    return found;
  };

  const shown = (version: StoredVersion, latest: number | undefined): HistoryVersion => {
    const store = usable();
    const { agent, run, prompt, by } = version.author;
    return {
      id: version.id,
      at: version.at,
      kind: version.kind,
      by,
      ...(agent === undefined ? {} : { agent }),
      ...(run === undefined ? {} : { run }),
      ...(prompt === undefined ? {} : { prompt }),
      ...(version.from === undefined ? {} : { from: version.from }),
      previous: store.previous(version.notebook, version.id),
      changes: store.changes(version.id),
      moved: version.moved,
      latest: version.id === latest,
    };
  };

  const grouped = <T>(session: Session, group: Group, work: () => T): T => {
    const recorder = recorders.get(session)?.recorder;
    return recorder === undefined ? work() : recorder.grouped(group, work);
  };

  prune();
  hideNewSecrets();

  return {
    /** Records `session`'s changes from here on, first what changed in its file since history last saw it. */
    attach,
    moved,
    /** A closed notebook's file is about to be deleted: history sees it once more. */
    deleting: async (ref: string, path: string): Promise<void> => {
      if (opened === undefined || !enabled()) return;
      const read = await readNotebook(path).catch((error: unknown) => {
        log.warn(
          { err: error, notebook: ref },
          "a notebook is deleted that history could not read",
        );
        return undefined;
      });
      if (read?.kind !== "read") return;
      quietly("record the notebook before it was deleted", (store) => {
        catchUp(store, ref, loadDocument(read.text, ref, options.ids).records.map(historyCell));
      });
    },
    deleted: (ref: string): void => {
      quietly("note that the notebook was deleted", (store) => {
        const id = store.find(ref);
        if (id !== undefined) store.markDeleted(id, at());
      });
    },
    grouped,

    /** A chat turn begins: `before` is the version it starts from. `end` is called once it is over, more than once at
     * will. */
    beginTurn: (session: Session, turn: Turn) => {
      const recorder = recorders.get(session)?.recorder;
      const before = recorder?.mark() ?? null;
      return { before, end: recorder?.turn(turn) ?? (() => undefined) };
    },
    /** Reads the notebook's versions, what is not written yet written; undefined when history has none. */
    read: <T>(
      session: Session,
      work: (store: HistoryStore, notebook: number) => T,
    ): T | undefined => {
      recorders.get(session)?.recorder.end();
      return quietly("be read", (store) => {
        const notebook = store.find(session.ref);
        return notebook === undefined ? undefined : work(store, notebook);
      });
    },

    list: async (input: {
      readonly settled: boolean;
      readonly notebook: string;
      readonly cell?: CellId | undefined;
      readonly query?: string | undefined;
      readonly before?: number | undefined;
      readonly limit: number;
    }): Promise<{ readonly versions: HistoryVersion[]; readonly more: boolean }> => {
      const row = await rowNow(input.notebook, input.settled);
      if (row === undefined) return { versions: [], more: false };
      const store = usable();
      const found = store.list(
        row,
        { before: input.before, cell: input.cell, limit: input.limit + 1 },
        input.query === undefined ? undefined : store.holding(input.query, input.cell),
      );
      const latest = store.latest(row)?.id;
      return {
        versions: found.slice(0, input.limit).map((version) => shown(version, latest)),
        more: found.length > input.limit,
      };
    },

    diff: async (input: {
      readonly settled: boolean;
      readonly notebook: string;
      readonly version: number;
      readonly against: "previous" | "now";
      readonly cell?: CellId | undefined;
      readonly content: boolean;
    }) => {
      const row = await rowNow(input.notebook, input.settled);
      const store = usable();
      const version = versionIn(row, input.version);
      const cells = store.cells(version.id);
      const previous = store.previous(version.notebook, version.id);
      const masked = (cell: Side): Side => ({
        ...cell,
        source: options.secrets.redact(cell.source),
      });
      // the oldest version kept: the notebook's beginning when it added every cell, else what came before is gone
      const began = store.changes(version.id).filter((each) => each.change === "added").length;
      const old = began === cells.length ? null : cells;
      const [before, after]: readonly [readonly Side[] | null, readonly Side[]] =
        input.against === "now"
          ? [cells, await cellsNow(input.notebook)]
          : [previous === null ? old : store.cells(previous), cells];
      const whole = diffNotebooks(
        before && documentOf(before.map(masked)),
        documentOf(after.map(masked)),
      );
      const byId = (cells: readonly Side[]) => new Map(cells.map((cell) => [cell.id, cell]));
      const was = byId(before ?? []);
      const is = byId(after);
      const about = (diff: NotebookDiff): NotebookDiff => {
        const rows = diff.rows
          .filter(
            ({ before: old, after: now }) =>
              input.cell === undefined || old?.id === input.cell || now?.id === input.cell,
          )
          .map((row) => withLarge(row, was, is));
        return { ...diff, rows, stats: statsOf(rows) };
      };
      return {
        version: shown(version, store.latest(version.notebook)?.id),
        against: input.against,
        notebook: input.content ? about(whole) : withoutSources(about(whole)),
      };
    },

    restore: async (
      session: Session,
      input: { readonly version: number; readonly cells?: readonly CellId[] | undefined },
      editor: Editor,
    ): Promise<Restored & { readonly version: number | null; readonly before: number }> => {
      const row = await rowNow(session.ref);
      const store = usable();
      const version = versionIn(row, input.version);
      const cells = store.cells(version.id);
      const now = session.context.cells.list().map(historyCell);
      const moved = diffNotebooks(documentOf(cells), documentOf(now)).rows.flatMap((each) =>
        each.moved === undefined || each.after === undefined ? [] : [each.after.id],
      );
      let done: Restored = { changed: [], kept: [], masked: [] };
      const recorder = recorders.get(session)?.recorder;
      const before = recorder?.restoring(version.id, () => {
        done = restoreCells(session, cells, input.cells, new Set(moved), editor);
      });
      // without the notebook as it is in history, a restore could lose it
      if (before === undefined || before === null)
        throw new HistoryUnavailable({ path: options.dir });
      const made = store.latest(version.notebook)?.id;
      return { ...done, before, version: made === undefined || made === before ? null : made };
    },

    deletedCells: async (
      notebook: string,
      limit: number,
      settled: boolean,
    ): Promise<DeletedCell[]> => {
      const row = await rowNow(notebook, settled);
      if (row === undefined) return [];
      const store = usable();
      const here = new Set((await cellsNow(notebook)).map((cell) => cell.id));
      const found = new Map<CellId, DeletedCell>();
      for (const each of store.deletions(row)) {
        if (found.size >= limit) break;
        if (here.has(each.cell) || found.has(each.cell) || each.source.trim() === "") continue;
        const held = store.previous(row, each.version.id);
        if (held === null) continue;
        const { by, agent } = each.version.author;
        found.set(each.cell, {
          cell: each.cell,
          type: each.type,
          name: each.name,
          source: each.source,
          at: each.version.at,
          by,
          ...(agent === undefined ? {} : { agent }),
          version: held,
        });
      }
      return [...found.values()];
    },

    deletedNotebooks: (): DeletedNotebook[] => {
      const store = usable();
      const open = new Set([...recorders.keys()].map((session) => session.ref));
      return store
        .gone()
        .flatMap((each) => {
          if (each.deleted === undefined && open.has(each.path)) return [];
          const last = store.latest(each.id);
          const cells = last === undefined ? [] : store.cells(last.id);
          if (last === undefined || cells.every((cell) => cell.source.trim() === "")) return [];
          return [
            { id: each.id, path: each.path, at: each.deleted ?? last.at, cells: cells.length },
          ];
        })
        .sort((a, b) => b.at.localeCompare(a.at));
    },
    /** Writes the deleted notebook `id` again, at `to` or where it was; answers the path it got, and the cells whose
     * code is not whole. */
    returnNotebook: async (
      id: number,
      to?: string,
    ): Promise<{ readonly path: string; readonly masked: CellId[] }> => {
      const store = usable();
      const row = store.gone().find((each) => each.id === id);
      const last = row === undefined ? undefined : store.latest(row.id);
      if (row === undefined || last === undefined)
        throw new InvalidParams({
          issues: [{ path: ["id"], message: "history has no deleted notebook with this id" }],
        });
      const cells = store.cells(last.id);
      const path = await writeReturned(options.root, to ?? row.path, cells.map(documentCell));
      store.move(id, path, at());
      return { path, masked: cells.filter((each) => each.form !== "whole").map(({ id }) => id) };
    },

    clear: async (notebook: string): Promise<void> => {
      const row = await rowNow(notebook);
      if (row !== undefined) usable().erase(row);
      const recorder = recorderOf(notebook);
      recorder?.restart();
      if (enabled()) recorder?.mark();
      bus.emit(notebook, "history.changed", {
        latest: usable().latest(usable().find(notebook) ?? 0)?.id ?? null,
      });
    },
    forget: (id: number): void => {
      if (
        usable()
          .gone()
          .some((each) => each.id === id)
      )
        usable().erase(id);
    },

    close: (): void => {
      closed = true;
      clearInterval(secretsTimer);
      clearInterval(timer);
      stopListening();
      for (const { recorder, stop } of recorders.values()) {
        stop();
        recorder.end();
      }
      recorders.clear();
      quietly("close its file", (store) => {
        store.close();
      });
    },
  };
}

/** The workspace's history, its file opened; without a file it can use, one that records nothing. */
export async function openHistory(options: HistoryOptions): Promise<History> {
  const { dir, root, jsnbDir, log, secrets } = options;
  const opened = await openPlace(dir, {
    root,
    jsnbDir,
    warn: (message, fields) => {
      log.warn(fields, message);
    },
  }).then(
    (db) => createStore(db, { root, secrets }),
    (error: unknown) => {
      log.warn({ err: error, dir }, "local history could not be opened; none is kept");
      return undefined;
    },
  );
  return createHistory(options, opened);
}
