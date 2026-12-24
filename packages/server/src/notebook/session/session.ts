// The daemon's notebook session: one per open notebook, holding the notebook file's state, the
// cells' status, the graph and stale flags, the autosave, the kernel and the queries; its parts share its context.
import type { Cell, CellId, EditInfo, NotebookState } from "@jsnb/core";
import { textHash } from "@jsnb/core";
import type { KernelSecrets } from "@jsnb/kernel-node";

import { identityOf } from "../../files/atomicWrite.js";
import { kernelLogPath } from "../../files/logs/kernelLog.js";
import type { SessionRealm } from "../realm/realm.js";
import { createRealm } from "../realm/realm.js";
import { heldKey } from "../query/engines.js";
import type { OutputQueryAnswer, OutputQueryRequest, QueryParts } from "../query/session.js";
import { outputQuery } from "../query/session.js";
import type { SessionOptions } from "./assemble.js";
import { contextOf } from "./assemble.js";
import type { CellChange } from "./changes.js";
import { onChange } from "./changes.js";
import type { SessionContext } from "./context.js";
import type { AddCell, UpdateCell, ReviewChangeInput } from "./edits.js";
import {
  addCell,
  deleteCell,
  isRecalled,
  markReviewed,
  moveCell,
  reopenReview,
  revertCell,
  reviewChange,
  updateCell,
} from "./edits.js";
import type { Editor } from "./provenance.js";
import type { ExportRequest } from "./exported.js";
import { compareCell, exportNotebook } from "./exported.js";
import type { ExternalOutcome, ExternalState } from "./external.js";
import {
  conflictOn,
  diskNotice,
  externalState,
  ownEdit,
  reconcileExternal,
  staleEdit,
} from "./external.js";
import { savesOutputs, textOf } from "./fileForm.js";
import { moveRecovery } from "../../files/notebooks/recovery.js";
import { moveKeptRuns } from "../../files/notebooks/savedRuns.js";
import { flushSidecarState, moveSidecarState } from "../../files/notebooks/sidecarState.js";
import { recoverOnOpen, recoveryKeeper } from "./recoveryCopy.js";
import { readNotebook } from "../../files/notebooks/notebookFile.js";
import { diffDisk } from "./diffDisk.js";
import { createHotReload } from "./hotReload.js";
import { reloadSession } from "./reload.js";
import { disposeDeleted } from "./runs/disposeDeleted.js";
import type { SessionRuns } from "./runApi.js";
import { createRuns } from "./runApi.js";
import type { ErrorsView, GraphView } from "./views.js";
import { errorsOf, graphOf, stateOf } from "./views.js";
import { watchFile } from "./watch.js";

export type { SessionOptions } from "./assemble.js";

export type Session = SessionRuns & {
  /** The notebook's ref now: a followed move or a rename of the open notebook changes it. */
  readonly ref: string;
  /** The notebook's file moved to `path`, the ref `to`: its events, kernel log and saves follow, its kernel runs on. */
  readonly moveTo: (to: string, path: string) => Promise<void>;
  /** Settles once a recovery copy left by an earlier session was taken back. */
  readonly opened: Promise<void>;
  readonly context: SessionContext;
  readonly state: () => NotebookState;
  readonly cell: (cell: CellId) => Cell;
  readonly add: (input: AddCell, editor: Editor) => Cell;
  readonly update: (input: UpdateCell, editor: Editor) => Cell;
  /** For an edit sent without `base` over a source the file on disk set: what to tell its caller. */
  readonly diskNotice: (input: UpdateCell) => string | undefined;
  /** cell.revert: the code from before the agent edits no one reviewed, put back as an edit by `editor`. */
  readonly revert: (cell: CellId, editor: Editor) => Cell;
  /** cell.reviewChange: one change of those edits kept, or undone as an edit by `editor`. */
  readonly reviewChange: (input: ReviewChangeInput, editor: Editor) => Cell;
  /** The cell's code came back, by the editor's undo or redo, to one its review went through. */
  readonly isRecalled: (cell: CellId) => boolean;
  readonly markReviewed: (cell: CellId) => Cell;
  /** `edit`, whose code the cell has again, is to review as it was. */
  readonly reopenReview: (cell: CellId, edit: EditInfo) => Cell;
  readonly move: (cell: CellId, after: CellId | null, editor: Editor) => readonly CellId[];
  readonly remove: (cell: CellId, editor: Editor) => void;
  /** Hears every change of a cell's code, with who made it; answers the way to stop. */
  readonly onChange: (heard: (change: CellChange) => void) => () => void;
  readonly save: (force: boolean) => Promise<string>;
  /** notebook.compareDisk: the file on disk against the text a save would write now. */
  readonly compareDisk: (content: boolean) => Promise<ReturnType<typeof diffDisk>>;
  /** The serialized file text a save would write now. */
  readonly serializedText: () => string;
  readonly reload: () => Promise<NotebookState>;
  /** A git operation of the app rewrote the file: merged now, as the watch would, with merging on or off. */
  readonly mergeDisk: () => Promise<ExternalOutcome>;
  readonly graph: () => GraphView;
  readonly errors: () => ErrorsView;
  readonly outputQuery: (request: OutputQueryRequest) => Promise<OutputQueryAnswer>;
  /** cell.compare: the cell's last run against the one before it. */
  readonly compare: (cell: CellId, limit: number) => ReturnType<typeof compareCell>;
  /** notebook.export: the notebook as HTML, Markdown, or a standalone .ts script, written into the workspace when a path is given. */
  readonly exportPage: (request: ExportRequest) => ReturnType<typeof exportNotebook>;
  /** The page that runs its client cells, the bridge calls into its kernel; its `restart` is realm.restart: the queued client runs end, then the page's full reset, every
   * client cell idle with no outputs. */
  readonly realm: SessionRealm & { readonly restart: () => Promise<void> };
  /** The secrets.* settings changed: the live kernel applies them at once (the next one starts with them). */
  readonly secretsChanged: () => void;
  readonly close: () => Promise<void>;
};

/**
 * The session's query engine: lets a value go from the worker when its retention drops.
 */
function queryParts(options: SessionOptions, context: SessionContext): QueryParts {
  context.runs.retained.onDrop((value) => {
    options.engines.release(heldKey(context.holdKey, value.execution, value.index));
  });
  return { engines: options.engines };
}

/** cell.delete: the cell goes, and the full values of its last run with it; its runs end first, the queued ones
 * unstarted and the one under way as an interrupt ends it, the page's run of it whatever its type became; once that
 * interrupt settled, the kernel runs the cell's disposers, so its routes and timers end with it. */
function removeCell(
  context: SessionContext,
  runs: Pick<SessionRuns, "dropRuns">,
  cell: CellId,
  editor: Editor,
): void {
  const { last, type } = context.cells.require(cell);
  const ended = runs.dropRuns(cell);
  deleteCell(context, cell, editor);
  if (last) context.runs.retained.drop(last.id);
  void disposeDeleted(context, { cell, type }, ended);
}

/** The cell edits of the session, each answered in the API's form. An edit whose base is not the cell's text holds
 * its cell in conflict (external.ts); any other edit of the code ends what the session knew of the
 * file's text for that cell. */
function edits(context: SessionContext, state: ExternalState) {
  const api = (record: Parameters<typeof context.cells.api>[0]) => context.cells.api(record);
  const own = <T extends { readonly id: CellId }>(record: T): T => {
    state.fromDisk.delete(record.id);
    return record;
  };
  return {
    cell: (cell: CellId) => api(context.cells.require(cell)),
    add: (input: AddCell, editor: Editor) => api(addCell(context, input, editor)),
    update: (input: UpdateCell, editor: Editor) => {
      const stale = staleEdit(context, state, input, editor);
      const before = textHash(context.cells.require(input.cell).source);
      const record = updateCell(context, input, editor);
      if (textHash(record.source) !== before)
        ownEdit(context, state, { cell: input.cell, before, stale }, editor);
      if (stale) conflictOn(context, [input.cell], [...state.held.keys()]);
      return api(input.source === undefined && input.type === undefined ? record : own(record));
    },
    revert: (cell: CellId, editor: Editor) => api(own(revertCell(context, cell, editor))),
    reviewChange: (input: ReviewChangeInput, editor: Editor) => {
      const record = reviewChange(context, input, editor);
      return api(input.decision === "undo" ? own(record) : record);
    },
    isRecalled: (cell: CellId) => isRecalled(context, cell),
    markReviewed: (cell: CellId) => api(markReviewed(context, cell)),
    reopenReview: (cell: CellId, edit: EditInfo) => api(reopenReview(context, cell, edit)),
    move: (cell: CellId, after: CellId | null, editor: Editor) =>
      moveCell(context, cell, after, editor),
  };
}

/** The session's answers to its autosave, set once the session's parts exist. */
type FileHookSlots = {
  run: () => Promise<"merged" | "conflict" | "unreadable" | "off">;
  recovery: (needed: boolean, now?: boolean) => Promise<boolean>;
};

/** The context of a session that knows its file: by its identity at open, then by each save's and each
 * read's; a write that finds the file changed asks `external` for the merge. */
function identifiedContext(
  options: SessionOptions,
  hooks: FileHookSlots,
): ReturnType<typeof contextOf> {
  const context = contextOf(options, {
    written: (identity) => {
      context.identity = identity;
    },
    external: () => hooks.run(),
    recovery: (needed, now) => hooks.recovery(needed, now),
    ...(options.missing ? { missing: options.missing } : {}),
  });
  void identityOf(options.path).then((identity) => {
    context.identity ??= identity; // a save that came first knows better
  });
  return context;
}

/** The notebook's file moved to `path` (ref `to`): the log first, then notebook.moved on the old stream, whose
 * subscribers follow it to `to`, then the context's ref and path. */
async function moveSession(
  options: SessionOptions,
  context: ReturnType<typeof contextOf>,
  to: string,
  path: string,
): Promise<void> {
  const from = context.ref;
  await context.moveLog(to);
  if (options.recoveryDir !== undefined)
    await moveRecovery(options.recoveryDir, from, to).catch((error: unknown) => {
      context.log.warn({ err: error, from, to }, "the recovery copy could not follow the notebook");
    });
  await moveSidecarState(context.root, from, to);
  await moveKeptRuns(context.root, from, to);
  context.emit("notebook.moved", { path: from, to });
  options.bus.moveStream(from, to);
  context.ref = to;
  context.path = path;
  context.logPath = kernelLogPath(options.logsDir, to);
  context.log.info({ from, to }, "the notebook's file moved; the session follows it");
}

/** The notebook's debugger, which a run waits for, a client cell's compile asks for its lines and the headless realm
 * asks before it closes its page or sends it a request it must answer. */
/** What each session last sent its kernel of the secrets (settings, flags, token). */
const sentSecrets = new WeakMap<SessionContext, string>();

function sendSecrets(context: SessionContext, secrets: KernelSecrets): void {
  sentSecrets.set(context, JSON.stringify(secrets));
  context.kernel.secrets(secrets);
}

/** Before a server run: the flags file and `.env` looked at now, so a hand edit applies to this run, and the kernel told
 * what changed since it last heard. */
function syncSecrets(options: SessionOptions, context: SessionContext): void {
  options.realm.secrets.refresh();
  const secrets = options.realm.secrets.kernelSecrets();
  if (sentSecrets.get(context) !== JSON.stringify(secrets)) sendSecrets(context, secrets);
}

/** notebook.reload: the file's text in place of the session's; the cells whose text it changed are the file's (a page
 * edit still made on their old text is a conflict), and the conflict is over. */
async function reloaded(context: SessionContext, state: ExternalState): Promise<void> {
  const before = new Map(
    context.cells.list().map((r) => [r.id, { source: r.source, type: r.type }]),
  );
  await context.autosave.exclusive(() => reloadSession(context)); // after the write under way
  state.held.clear();
  state.order = false;
  for (const record of context.cells.list()) {
    const was = before.get(record.id);
    if (was !== undefined && was.source !== record.source)
      state.fromDisk.set(record.id, { hash: textHash(record.source), before: was });
  }
}

/** notebook.save; a forced one ends the conflict with the session's text. */
async function saved(context: SessionContext, state: ExternalState, force: boolean) {
  const at = await context.autosave.save(force);
  if (force) {
    state.held.clear();
    state.order = false;
  }
  return at;
}

/** notebook.compareDisk: the notebook's file against the text a save would write now. */
async function compareDisk(
  options: SessionOptions,
  context: SessionContext,
  content: boolean,
): Promise<ReturnType<typeof diffDisk>> {
  const read = await readNotebook(context.path);
  const text = sessionText(options, context);
  return diffDisk({ path: context.ref, content }, read.kind === "read" ? read.text : null, text);
}

/** The file text a save would write now. */
function sessionText(options: SessionOptions, context: SessionContext): string {
  const save = savesOutputs(context.settings(), context.header);
  return textOf(
    context.header,
    context.cells.list(),
    { save, redact: options.realm.secrets.view("file") },
    context.ref,
  );
}

/** The recovery copy: kept by the autosave's hook, taken back at open; `opened` once that is done. */
function recoveryParts(
  options: SessionOptions,
  context: SessionContext,
  parts: { readonly state: ExternalState; readonly hook: FileHookSlots },
): Promise<void> {
  const dir = options.recoveryDir;
  if (dir === undefined) return Promise.resolve();
  const keeper = recoveryKeeper(dir, context, () => sessionText(options, context));
  parts.hook.recovery = keeper.keep;
  return context.autosave
    .exclusive(async () => {
      if (await recoverOnOpen(dir, context, parts.state)) keeper.found();
    })
    .catch((error: unknown) => {
      context.log.warn({ err: error }, "the notebook's recovery copy could not be read");
    });
}

/** The session of an opened notebook; its kernel starts now, without waiting for `ready`. */
export function createSession(options: SessionOptions): Session {
  const hook: FileHookSlots = {
    run: () => Promise.resolve("off"),
    recovery: () => Promise.resolve(false),
  };
  const context = identifiedContext(options, hook);
  void context.kernel.ready().catch(() => undefined); // a failed start is logged and reported as kernel.status dead
  const realm = createRealm(context, options.realm);
  const runs = createRuns(context, realm);
  const query = queryParts(options, context);
  const hotReload = createHotReload(context);
  context.hooks.beforeServerRun = () => {
    syncSecrets(options, context);
    hotReload.syncKernel();
    return Promise.resolve();
  };
  // the merge of another program's edits into the session, unless files.mergeExternalChanges is off: run by
  // the watch on the file, and by a write that finds the file changed
  const state = externalState();
  const merge = async () => {
    const outcome = await reconcileExternal(context, state, (cell) => void runs.dropRuns(cell));
    hotReload.refresh();
    return outcome;
  };
  const on = () => context.settings()["files.mergeExternalChanges"];
  hook.run = async () => {
    if (!on()) return "off";
    const outcome = await merge();
    return outcome === "conflict" || outcome === "unreadable" ? outcome : "merged";
  };
  const watch = watchFile({
    path: () => context.path,
    log: context.log,
    debounceMs: options.watchDebounceMs ?? 100,
    everyMs: options.fileCheckMs ?? 2000,
    check: async () => {
      if (on()) await context.autosave.exclusive(merge);
    },
  });
  const prevEdited = context.hooks.edited;
  context.hooks.edited = (cell, before) => {
    prevEdited(cell, before);
    hotReload.refresh();
  };
  const opened = recoveryParts(options, context, { state, hook }).then(() => {
    hotReload.refresh();
  });
  const cellEdits = edits(context, state);
  return {
    ...runs,
    get ref() {
      return context.ref;
    },
    opened,
    // the watch rearmed on the new path, the headless page of the old name closed
    moveTo: async (to, path) => {
      await moveSession(options, context, to, path);
      watch.rearm();
      realm.moved();
    },
    context,
    state: () => stateOf(context, realm.status()),
    ...cellEdits,
    add: (input, editor) => {
      const added = cellEdits.add(input, editor);
      hotReload.refresh();
      return added;
    },
    diskNotice: (input) => diskNotice(context, state, input),
    onChange: (heard) => onChange(context, heard),
    remove: (cell, editor) => {
      removeCell(context, runs, cell, editor);
      hotReload.refresh();
    },
    save: (force) => saved(context, state, force),
    compareDisk: (content) => compareDisk(options, context, content),
    serializedText: () => sessionText(options, context),
    reload: async () => {
      await reloaded(context, state);
      hotReload.refresh();
      return stateOf(context, realm.status());
    },
    // the app's own git operations: brought in step whatever files.mergeExternalChanges says of other programs' edits
    mergeDisk: () => context.autosave.exclusive(merge),
    graph: () => graphOf(context),
    errors: () => errorsOf(context),
    outputQuery: (request) => outputQuery(context, query, request),
    compare: (cell, limit) => compareCell(context, cell, limit),
    exportPage: (request) => exportNotebook(context, request, options.realm.secrets.view("file")),
    realm: { ...realm, restart: runs.restartRealm },
    secretsChanged: () => {
      sendSecrets(context, options.realm.secrets.kernelSecrets());
    },
    close: async () => {
      hotReload.close();
      watch.close();
      await context.autosave.flush();
      await flushSidecarState(context.root, context.ref);
      await context.kept.flush();
      context.autosave.close();
      realm.close();
      await runs.stop();
      context.runs.retained.clear(); // what the JSON engine holds of this notebook goes with it
      context.closeLog();
      context.emit("notebook.closed", { path: context.ref });
    },
  };
}
