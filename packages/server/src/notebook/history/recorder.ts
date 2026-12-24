// What a session's changes become in local history. Changes are written about a second after they pause, into one
// version for as long as the same author goes on: a pause of half a minute, five minutes in all, or another author ends
// it and the next change starts a new one. Code about to be lost (a cell deleted or emptied before any version held it)
// ends the version first, so what was typed and thrown away within one of them can still be found.
import type { HistoryKind } from "@jsnb/core";
import { actorOf } from "@jsnb/core";

import type { Author, HistoryCell, HistoryStore } from "../../files/history/store.js";
import { sameCells } from "../../files/history/store.js";
import type { Editor } from "../session/provenance.js";

/** The chat turn under way: what the agent changes meanwhile is its. */
export type Turn = {
  readonly run: string;
  readonly prompt: string;
  readonly agent: string;
  /** Whether a change of the notebook's file is the agent's own. */
  readonly writesFiles: boolean;
};

/** How a group of changes made at once reads in the list, instead of as edits. */
export type Group = { readonly kind: Exclude<HistoryKind, "first">; readonly from?: number };

export type Timing = {
  /** The pause after which the changes are written. */
  readonly writeMs: number;
  /** The pause that ends a version. */
  readonly pauseMs: number;
  /** The longest a version goes on. */
  readonly spanMs: number;
};
export const defaultTiming: Timing = { writeMs: 1000, pauseMs: 30_000, spanMs: 300_000 };

export type RecorderOptions = {
  readonly store: HistoryStore;
  readonly notebook: () => number;
  readonly cells: () => readonly HistoryCell[];
  readonly now: () => Date;
  readonly timing: Timing;
  /** Off (history.enabled): the changes are followed, none is kept. */
  readonly enabled: () => boolean;
  readonly wrote: (latest: number | null) => void;
  readonly failed: (error: unknown) => void;
};

type Open = {
  readonly author: Author;
  readonly group: Group;
  readonly startedAt: number;
  touchedAt: number;
  id: number | null;
  /** The cells last written under `id`. */
  held: readonly HistoryCell[] | null;
};

const editing: Group = { kind: "edit" };

const sameAuthor = (a: Author, b: Author): boolean =>
  a.by === b.by && a.agent === b.agent && a.run === b.run;

export type Recorder = ReturnType<typeof createRecorder>;

/** A recorder whose notebook is, now, as its newest version (`known`: its cells; null when it has none). */
export function createRecorder(options: RecorderOptions, known: readonly HistoryCell[] | null) {
  const { store, timing } = options;
  /** The cells of the last version that has ended. */
  let ended: readonly HistoryCell[] | null = known;
  /** The cells as last heard of. */
  let current: readonly HistoryCell[] = options.cells();
  let open: Open | undefined;
  let dirty = false;
  /** When the oldest change not written yet was made. */
  let dirtySince = 0;
  let turn: Turn | undefined;
  let group = editing;
  let soon: ReturnType<typeof setTimeout> | undefined;
  /** A restore is under way: what it replaces is kept even with history off. */
  let restoring = false;
  const keeps = (): boolean => restoring || options.enabled();

  const write = (): void => {
    clearTimeout(soon);
    if (!dirty || open === undefined) return;
    dirty = false;
    if (!keeps()) return;
    try {
      const notebook = options.notebook();
      const was = open.id;
      if (ended !== null && sameCells(ended, current)) {
        // back to where the version started: there is nothing to tell
        if (was !== null) store.drop(was);
        open.id = null;
        open.held = null;
      } else {
        const input = {
          at: new Date(open.touchedAt).toISOString(),
          kind: open.group.kind,
          author: open.author,
          from: open.group.from,
          cells: current,
          before: ended,
        };
        open.id = store.write(notebook, input, was ?? undefined);
        open.held = current;
      }
      options.wrote(store.latest(notebook)?.id ?? null);
    } catch (error) {
      options.failed(error);
    }
  };

  /** Ends the version under way with what there is. */
  const end = (): void => {
    write();
    if (open === undefined) return;
    ended = open.held ?? ended; // a change that could not be written is told with the next one
    open = undefined;
  };

  /** Ends the version under way; answers the version that holds the notebook as it is, made when there is none. */
  const mark = (): number | null => {
    end();
    if (!keeps()) return null;
    try {
      const notebook = options.notebook();
      const latest = store.latest(notebook);
      if (latest !== undefined && ended !== null && sameCells(ended, current)) return latest.id;
      const id = store.write(notebook, {
        at: options.now().toISOString(),
        kind: ended === null ? "first" : "edit",
        author: { by: "user" },
        cells: current,
        before: ended,
      });
      ended = current;
      options.wrote(id);
      return id;
    } catch (error) {
      options.failed(error);
      return null;
    }
  };

  const authorOf = (editor: Editor): Author => {
    const by = actorOf(editor);
    if (turn !== undefined && (by === "agent" || (by === "external" && turn.writesFiles)))
      return { by: "agent", agent: turn.agent, run: turn.run, prompt: turn.prompt };
    return { by, agent: editor.agent };
  };

  /** Whether `next` drops code that no version that ended holds. */
  const loses = (next: readonly HistoryCell[]): boolean => {
    const after = new Map(next.map((cell) => [cell.id, cell]));
    const kept = new Map((ended ?? []).map((cell) => [cell.id, cell]));
    return current.some(
      (cell) =>
        cell.source.trim() !== "" &&
        (after.get(cell.id)?.source ?? "").trim() === "" &&
        kept.get(cell.id)?.source !== cell.source,
    );
  };

  const over = (at: number, author: Author, next: readonly HistoryCell[]): boolean =>
    open !== undefined &&
    (!sameAuthor(open.author, author) ||
      open.group !== group ||
      at - open.touchedAt > timing.pauseMs ||
      at - open.startedAt > timing.spanMs ||
      loses(next));

  /** Makes `work`'s changes one version of its own that reads as `as`. */
  const grouped = <T>(as: Group, work: () => T): T => {
    end();
    group = as;
    try {
      return work();
    } finally {
      end();
      group = editing;
    }
  };

  return {
    /** `editor` changed the notebook. */
    touch: (editor: Editor): void => {
      const next = options.cells();
      if (sameCells(next, current)) return;
      const at = options.now().getTime();
      const author = authorOf(editor);
      if (over(at, author, next)) end();
      open ??= { author, group, startedAt: at, touchedAt: at, id: null, held: null };
      open.touchedAt = at;
      current = next;
      if (!dirty) dirtySince = at;
      dirty = true;
      // someone who never pauses is written every ten pauses, so a crash takes little
      if (at - dirtySince >= timing.writeMs * 10) {
        write();
        return;
      }
      clearTimeout(soon);
      soon = setTimeout(write, timing.writeMs);
      soon.unref();
    },
    /** Writes what there is; the version goes on. */
    write,
    end,
    mark,
    /** The agent's changes from here on are `next`'s, until the answer is called; once another turn began, it does
     * nothing: a turn stopped by a reset may settle after the next one started. */
    turn: (next: Turn): (() => void) => {
      end();
      turn = next;
      return () => {
        if (turn !== next) return;
        end();
        turn = undefined;
      };
    },
    grouped,
    /** Runs `work`, which brings version `from` back, once a version holds the notebook as it is, with history off too;
     * answers that version, or null, `work` not run, when there can be none. */
    restoring: (from: number, work: () => void): number | null => {
      restoring = true;
      try {
        const before = mark();
        if (before !== null) grouped({ kind: "restore", from }, work);
        return before;
      } finally {
        restoring = false;
      }
    },
    /** The history was erased: what there is now is where it starts again. */
    restart: (): void => {
      clearTimeout(soon);
      open = undefined;
      dirty = false;
      ended = null;
    },
  };
}
