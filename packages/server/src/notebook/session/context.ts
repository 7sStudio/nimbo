// What every part of an open notebook's session shares: its ref and file, its cells, the document's own fields, the
// events it emits (on its own stream), the kernel, the autosave, the clock and ids, the settings and the log.
import type { CellId, EventType, Graph, IdGenerator, NotebookState, Settings } from "@jsnb/core";
import type { EventBatch, ExportEntry, LateOutput } from "@jsnb/kernel-node";

import type { EventInput } from "../../events/bus.js";
import type { Log } from "../../events/log.js";
import type { FileIdentity } from "../../files/atomicWrite.js";
import type { KernelSupervisor } from "../../kernel/supervisor.js";
import type { Autosaver } from "./autosave.js";
import type { CellStore } from "./cells.js";
import type { ExportsClock } from "./runs/exportsClock.js";
import type { Retained } from "./runs/retained.js";

/** The notebook file's own fields, written back as they were read. */
export type DocumentHeader = {
  readonly version: number;
  readonly extra: Readonly<Record<string, unknown>>;
  /** The file had an `outputs` key when it was read: outputs.save `auto` keeps saving them. */
  readonly outputs: boolean;
};

export type Emit = <T extends EventType>(type: T, data: EventInput<T>) => void;

/** The client cells to run again for a tab that attached holding no client run. */
export type Rerun = {
  /** The tab the runs are for. */
  readonly realmId: string;
  /** The cells to run again, in order. */
  readonly cells: readonly CellId[];
  /** Whether that tab still holds the realm. */
  readonly live: () => boolean;
};

/** What the kernel reports outside a run, wired by the parts that use it (runs, the bridge). */
export type SessionHooks = {
  lateOutput: (late: LateOutput) => void;
  exports: (names: readonly ExportEntry[]) => void;
  /** A flush of the kernel's `emit` calls. */
  events: (batch: EventBatch) => void;
  /** Whether a page holds the client realm, told to a kernel when it is ready. */
  pageAttached: () => boolean;
  /** A deleted client cell: the attached page runs its cleanups (its timers, listeners and `on` end). */
  disposeClient: (cell: CellId) => void;
  /** The kernel died or a restart killed it: the exports it had are gone. */
  kernelEnded: () => void;
  /** Awaited before a server cell's code goes to the kernel. */
  beforeServerRun: (cell: CellId) => Promise<void>;
  /** Awaited before a client cell's code goes to the page. */
  beforeClientRun: (cell: CellId) => Promise<void>;
  /** A cell's code or type changed (an edit, a revert, a reload): it leaves an auto-run cascade. */
  edited: (cell: CellId, before: Graph) => void;
  /** Settles once the run of `cell` under way, if any, ended (at once otherwise, after a microtask). */
  runEnded: (cell: CellId) => Promise<void>;
  /** A cell is about to be deleted: waiting in a cascade, it leaves it, and what depends on it is held back. */
  deleting: (cell: CellId) => void;
  /** The kernel ended (died, restarted, closed) or the page's realm was reset: what ran there is gone. */
  realmEnded: (realm: "server" | "client") => void;
  /** A tab attached holding no client run: the client cells its realm had run go again for it (realm.rerunOnReload). */
  rerunClient: (rerun: Rerun) => void;
  /** NotebookState.autoRun: the cascade under way. */
  autoRunState: () => NonNullable<NotebookState["autoRun"]>;
};

/** What the runs share: the retained full values and whether the daemon itself is ending the kernel. */
type RunState = {
  readonly retained: Retained;
  /** The kernel's exports messages, which a server run waits for before it ends. */
  readonly exports: ExportsClock;
  /** Set while a restart or a close ends the kernel: the running run's KernelDead is then an interruption. */
  ending: boolean;
  /** Kernel restarts so far: a bridge call that saw one begin was cut by it (KernelRestarted). */
  restarts: number;
  /** Runs started since the kernel started: the last execution count given (Execution.count). */
  executions: number;
  /** The outputs.retainMaxBytes the kernel last launched with, at which it cuts a full form. */
  kernelBudget: number;
};

export type SessionContext = {
  /** The notebook's ref and file, both changed when its file moves (moves.ts). */
  ref: string;
  path: string;
  /** The kernel's log file, what kernel.log reads; it follows a move. */
  logPath: string;
  /** Which file `path` names (device and inode) as last opened or written; how a moved file is found. */
  identity: FileIdentity | undefined;
  /** The session took unsaved text from a recovery copy written at this time (recovery.ts). */
  recovered?: string | undefined;
  /** The ref the session opened under: the stable prefix of the query engines' held keys, whatever moves follow. */
  readonly holdKey: string;
  /** The workspace folder: the kernel's cwd and where pre-flight looks for packages. */
  readonly root: string;
  /** How long a kernel's snapshot or bindings request and the page's reset may take (startServer's option). */
  readonly requestTimeoutMs: number;
  readonly cells: CellStore;
  header: DocumentHeader;
  readonly emit: Emit;
  readonly hooks: SessionHooks;
  readonly log: Log;
  readonly ids: IdGenerator;
  readonly now: () => Date;
  readonly settings: () => Settings;
  readonly kernel: KernelSupervisor;
  readonly autosave: Autosaver;
  /** Keeps the cells' last runs beside a `.nimbo.ts`, soon; `flush` writes them now. */
  readonly kept: { readonly ask: () => void; readonly flush: () => Promise<void> };
  readonly runs: RunState;
};
