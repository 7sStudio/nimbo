// The notebook store: the mirror of one notebook (mirror.ts), kept by sync.ts; the getters the views
// read; the connection state the top bar shows; and the command actions, each one registry command for the notebook
// the page shows. Runs do not wait; their progress arrives as events. A failure becomes a toast and the action
// resolves undefined (attempt.ts). Undo of a delete is undo.ts.
import type {
  AgentNotebookState,
  Cell,
  CellId,
  CellPosition,
  CellType,
  Execution,
  Selection,
} from "@jsnb/core";
import {
  bridgeEvents,
  isJsnbError,
  languageLsp,
  languageRename,
  notebookBridge,
  textHash,
  workspaceUpload,
} from "@jsnb/core";
import type { ConnectionStatus, SocketClient } from "@jsnb/client";
import { defineStore } from "pinia";
import { computed, shallowRef, watch } from "vue";

import { attempter, usePageReport } from "./attempt.js";
import type { Mirror } from "./mirror.js";
import { emptyMirror } from "./mirror.js";
import { followed } from "./follow.js";
import { markedOf, neighbourOf } from "./marked.js";
import { allMissing } from "./missing.js";
import { sectionsOf, visibleCells } from "./sections.js";
import { useSettingsStore } from "./settings.js";
import { useSessionStore } from "./socket.js";
import { useUiStore } from "./ui.js";
import { useUndoStore } from "./undo.js";

/** The socket's status, with a refused realm.attach (REALM_ATTACHED, 1011) read as a view-only tab. */
export type Connection = ConnectionStatus | "viewOnly";

/** How this tab's realm.attach went: not settled yet, attached, refused as a second tab, or refused otherwise (the
 * error's message). A page without a realm (the output tab) stays `pending`; a debug window's notebook view, which never
 * attaches, is `watching`. */
export type PageAttach =
  | { readonly state: "pending" | "attached" | "watching" }
  /** `takenOver`: this tab held the notebook until another tab took it over. */
  | { readonly state: "viewOnly"; readonly takenOver?: boolean }
  | { readonly state: "failed"; readonly message: string };

/** What cell.update may change from the page; meta.lastEdit is the server's. */
type CellPatch = Pick<
  Parameters<SocketClient["cell"]["update"]>[0],
  "source" | "type" | "meta" | "base"
>;

/** A RenameRefused the daemon answered: -32603 with the error's name in its data. */
function isRefusal(error: unknown): error is Error {
  if (!isJsnbError(error)) return false;
  const data: unknown = error.data;
  return (
    error.name === "RenameRefused" ||
    (typeof data === "object" && data !== null && "name" in data && data.name === "RenameRefused")
  );
}

/** `after` for moving `cell` one place up or down in `order`; undefined at either end. */
function neighbourAfter(
  order: readonly CellId[],
  cell: CellId,
  step: -1 | 1,
): CellId | null | undefined {
  const at = order.indexOf(cell);
  const target = at + step;
  if (at < 0 || target < 0 || target >= order.length) return undefined;
  return step === -1 ? (order[target - 1] ?? null) : (order[target] ?? null);
}

type Move = (
  cell: CellId,
  after: CellId | null,
) => Promise<{ readonly order: readonly CellId[] } | undefined>;

/** Where a move puts which cells: `ids` in order, the first after `after` (null: at the top), each next after the one
 * before it; undefined when there is nowhere to go. */
type MovePlan = { readonly ids: readonly CellId[]; readonly after: CellId | null } | undefined;

/** Moves, one after another, each planned from the order the previous one answered: quick ⌥↓ presses each move the
 * cell one more place, while the events of the earlier moves may still be on their way to the store. A plan of several
 * cells (a collapsed section, store/sections.ts) is one move per cell. */
function stepper(move: Move) {
  let queue: Promise<unknown> = Promise.resolve();
  let answered: readonly CellId[] | null = null;
  let pending = 0;
  return (order: readonly Cell[], plan: (order: readonly CellId[]) => MovePlan) => {
    pending += 1;
    const next = queue.then(async () => {
      const planned = plan(answered ?? order.map((each) => each.id));
      let done: Awaited<ReturnType<Move>> = undefined;
      let after = planned?.after ?? null;
      for (const cell of planned?.ids ?? []) {
        done = await move(cell, after);
        if (done === undefined) break;
        answered = done.order;
        after = cell;
      }
      pending -= 1;
      if (pending === 0) answered = null;
      return done;
    });
    // a move that threw (attempt answers undefined, so none should) never stops the ones after it
    queue = next.catch(() => {
      pending = 0;
      answered = null;
    });
    return next;
  };
}

export const useNotebookStore = defineStore("notebook", () => {
  const session = useSessionStore();
  const settings = useSettingsStore();
  const ui = useUiStore();
  const report = usePageReport();
  const mirror = shallowRef<Mirror>(emptyMirror);
  const attach = shallowRef<PageAttach>({ state: "pending" });
  const client = () => session.session().client;
  const notebook = () => session.session().notebook;
  const attempt = attempter(report);
  const { sync, hydrate, reopened, close } = followed(mirror, {
    client,
    notebook,
    attempt,
    report,
    session: () => session.session(),
    diagnostics: () => settings.valueOf("editor.diagnostics") !== false,
    notice: (text: string) => {
      ui.toast({ kind: "error", title: text });
    },
  });

  // When the selected cell is deleted (its toolbar, its menu, D D, a cut, an agent), the cell above it is selected, the
  // one below when it was the first, in command mode; cells/useFocusFollow.ts moves the focus to it.
  watch(
    () => mirror.value.notebook?.cells.map((cell) => cell.id) ?? [],
    (now, before) => {
      const selected = ui.selected;
      if (selected === null || now.includes(selected) || !before.includes(selected)) return;
      ui.setMode("command");
      ui.follow(neighbourOf(before, new Set(now), selected));
    },
  );

  /** How a view-only tab takes the live page over: realm/mount.ts hands the way in, the banner calls it. */
  let takeOverHow: (() => Promise<unknown>) | null = null;

  const cells = computed(() => mirror.value.notebook?.cells ?? []);
  const byId = computed(() => new Map(cells.value.map((cell) => [cell.id, cell])));
  const sections = computed(() => sectionsOf(cells.value));

  const undo = useUndoStore();
  /** Deletes `cell`; resolves the daemon's answer and what an undo needs, or undefined when it failed. */
  const deleteOne = async (order: readonly Cell[], cell: CellId) => {
    const at = order.findIndex((each) => each.id === cell);
    const target = order[at];
    if (target === undefined) return undefined;
    const answer = await attempt(() => client().cell.delete({ notebook: notebook(), cell }));
    if (answer === undefined) return undefined;
    return { answer, deleted: { cell: target, after: order[at - 1]?.id ?? null } };
  };

  const move = (cell: CellId, after: CellId | null) =>
    attempt(() => client().cell.move({ notebook: notebook(), cell, after }));
  const steps = stepper(move);

  return {
    mirror,
    connection: computed<Connection>(() =>
      session.status === "live" && attach.value.state === "viewOnly" ? "viewOnly" : session.status,
    ),
    hydrate,
    apply: sync.apply,
    refreshRoutes: sync.refreshRoutes,
    refreshDiagnostics: sync.refreshDiagnostics,
    dropDiagnostics: sync.dropDiagnostics,
    attach,
    reopened,
    /** The error that stopped the page's start, or null (the session's failure, for the views). */
    startFailure: computed(() => session.failure),
    /** The notebook the page asked for, from the start's first moment (a failed start's banner names it). */
    pageName: computed(() => session.notebook),
    /** A session is running: what writes a setting or calls the daemon has a socket to go through. */
    started: computed(() => session.current !== null),
    /** realm/mount.ts reports each attach's outcome here. */
    setAttach: (outcome: PageAttach) => {
      attach.value = outcome;
    },
    setTakeOver: (given: () => Promise<unknown>) => {
      takeOverHow = given;
    },
    /** The other tab turns view-only. */
    takeOver: async () => {
      if (attach.value.state === "viewOnly") await takeOverHow?.();
    },
    close,

    cellsInOrder: cells,
    byId,
    /** The headings' sections and the cells collapsed ones hide (store/sections.ts). */
    sections,
    /** The cells the page shows, in order: those no collapsed heading hides. */
    visibleInOrder: computed(() => visibleCells(cells.value, sections.value)),
    selectedCell: computed(() => {
      const id = ui.selected;
      return id === null ? undefined : byId.value.get(id);
    }),
    /** The cells the selection marks, in order (store/marked.ts): the selected one alone without a range. */
    markedCells: computed(() => markedOf(cells.value, ui.selected, ui.anchor)),
    runningCell: computed(() => mirror.value.notebook?.kernel.executing ?? null),
    staleCount: computed(() => cells.value.filter((cell) => cell.stale).length),
    /** The cells with an agent edit no one reviewed yet (`EditInfo.review`). */
    agentEditCount: computed(
      () => cells.value.filter((cell) => cell.meta.lastEdit?.review !== undefined).length,
    ),
    errors: computed(() => cells.value.filter((cell) => cell.status === "error")),
    /** The language service's diagnostics over the cells there are (Problems' count). */
    diagnosticCount: computed(() =>
      cells.value.reduce(
        (sum, cell) => sum + (mirror.value.diagnostics.get(cell.id)?.length ?? 0),
        0,
      ),
    ),
    /** The packages the cells' last runs found missing (MissingPackage), each once. */
    missingPackages: computed(() =>
      allMissing(cells.value.map((cell) => mirror.value.executions.get(cell.id)?.error)),
    ),
    lastExecutionOf: (cell: CellId): Execution | undefined => mirror.value.executions.get(cell),

    /** Runs `cell`; `source`, the editor's text not yet sent, is saved and run at once, `base` the
     * textHash of the text it was typed on. */
    run: (cell: CellId, source?: string, base?: string) =>
      attempt(() =>
        client().cell.run({
          notebook: notebook(),
          cell,
          wait: false,
          ...(source === undefined ? {} : { source }),
          ...(base === undefined ? {} : { base }),
        }),
      ),
    runSelection: (select: Selection) =>
      attempt(() => client().notebook.run({ notebook: notebook(), select, wait: false })),
    /** notebook.clearOutputs: the cells' outputs and counts gone (every cell when none are named). */
    clearOutputs: (cells?: readonly CellId[]) =>
      attempt(() =>
        client().notebook.clearOutputs({
          notebook: notebook(),
          ...(cells === undefined ? {} : { cells: [...cells] }),
        }),
      ),
    interrupt: () => attempt(() => client().kernel.interrupt({ notebook: notebook() })),
    restart: (all = false) => attempt(() => client().kernel.restart({ notebook: notebook(), all })),
    save: (force = false) => attempt(() => client().notebook.save({ notebook: notebook(), force })),
    reload: () => attempt(() => client().notebook.reload({ notebook: notebook() })),
    /** cell.compare: the last run against the one before it; a failure is the dialog's own line. */
    compare: (cell: CellId) => client().cell.compare({ notebook: notebook(), cell }),
    /** kernel.scope of one realm; a failure (a lost socket) is the panel's own line, never a toast on every refresh. */
    scope: async (realm: "server" | "client") => {
      try {
        return await client().kernel.scope({ notebook: notebook(), realm });
      } catch (error) {
        return { failed: error instanceof Error ? error.message : String(error) };
      }
    },
    bindings: (cell: CellId) =>
      attempt(() => client().cell.bindings({ notebook: notebook(), cell })),
    outputValue: (cell: CellId, index: number, path = "$", offset = 0) =>
      attempt(() => client().cell.outputValue({ notebook: notebook(), cell, index, path, offset })),

    /** language.lsp: one LSP message of the page's client; the reply text, null for a notification. */
    lsp: async (message: string) =>
      (await client().call(languageLsp, { notebook: notebook(), message })).reply,
    /** notebook.bridge: the server cells' exports with TypeScript's signatures; null when the call fails (the panel
     * keeps what it read from the sources). */
    bridge: async () =>
      (
        await client()
          .call(notebookBridge, { notebook: notebook() })
          .catch(() => null)
      )?.exports ?? null,
    /** bridge.events: each event name's counts; null when the call fails. */
    bridgeEvents: async () =>
      (
        await client()
          .call(bridgeEvents, { notebook: notebook() })
          .catch(() => null)
      )?.events ?? null,
    /** language.rename: the refusal's reason, or null once every cell changed; another failure is a toast. */
    rename: async (cell: CellId, position: CellPosition, newName: string) => {
      try {
        await client().call(languageRename, { notebook: notebook(), cell, position, newName });
        return null;
      } catch (error) {
        if (isRefusal(error)) return error.message;
        await attempt(() =>
          Promise.reject(error instanceof Error ? error : new Error(String(error))),
        );
        return null;
      }
    },

    update: (cell: CellId, patch: CellPatch) =>
      attempt(() => client().cell.update({ notebook: notebook(), cell, ...patch })),
    /** cell.revert: the code from before an agent's edits no one reviewed, put back by the server. */
    revert: (cell: CellId) => attempt(() => client().cell.revert({ notebook: notebook(), cell })),
    /** cell.reviewChange: the change of an agent's edit at `line` kept or undone, on the code the page shows. */
    reviewChange: (cell: Cell, line: number, decision: "keep" | "undo") =>
      attempt(() =>
        client().cell.reviewChange({
          notebook: notebook(),
          cell: cell.id,
          line,
          decision,
          base: textHash(cell.source),
        }),
      ),
    /** Adds a cell after `after` (null: at the top; undefined: at the end); resolves the new cell. */
    add: async (type: CellType, after?: CellId | null, source = "") =>
      (
        await attempt(() =>
          client().cell.add({
            notebook: notebook(),
            type,
            source,
            ...(after === undefined ? {} : { after }),
          }),
        )
      )?.cell,
    move,
    /** Moves `cell` one place up or down among `order`; nothing at either end. */
    moveBy: (order: readonly Cell[], cell: CellId, step: -1 | 1) =>
      steps(order, (ids) => {
        const after = neighbourAfter(ids, cell, step);
        return after === undefined ? undefined : { ids: [cell], after };
      }),
    /** Moves cells by a plan made from the latest order (a block of cells, a drop at a place). */
    movePlanned: steps,

    /** Deletes `cell` (the one before it in `order` is where an undo puts it back) and offers the undo. */
    remove: async (order: readonly Cell[], cell: CellId) => {
      const done = await deleteOne(order, cell);
      if (done !== undefined) undo.remember([done.deleted]);
      return done?.answer;
    },
    /** Formats one code cell or all code cells in the notebook. */
    format: (cell?: CellId) =>
      attempt(() =>
        client().cell.format({
          notebook: notebook(),
          ...(cell === undefined ? {} : { cell }),
        }),
      ),
    /** Uploads a data file (.csv/.tsv/.json/.ndjson/.sqlite/.db) into the workspace without overwriting. */
    uploadFile: (input: {
      readonly name: string;
      readonly contentBase64: string;
      readonly folder?: string;
    }) => attempt(() => client().call(workspaceUpload, input)),
    /** Replaces the mirror's hydrated agent state (before live agent.state events arrive). */
    setAgentState: (state: AgentNotebookState) => {
      mirror.value = { ...mirror.value, agent: state };
    },
    /** Deletes `ids` (a marked range, in order) bottom-up, so each one's place is still there when an undo of the
     * whole range puts it back; one toast offers that undo. */
    removeAll: async (order: readonly Cell[], ids: readonly CellId[]) => {
      const deleted = [];
      for (const cell of [...ids].reverse()) {
        const done = await deleteOne(order, cell);
        if (done !== undefined) deleted.push(done.deleted);
      }
      undo.remember(deleted);
      return deleted.length;
    },
  };
});
