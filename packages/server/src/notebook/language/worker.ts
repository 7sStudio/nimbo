// The language worker's entry: one language project per notebook over one shared
// document registry, synced via full snapshots or incremental cell deltas.
import { parentPort, workerData } from "node:worker_threads";

import type { CellId } from "@jsnb/core";
import type { LanguageCell, LanguageProject } from "@jsnb/language";
import { createDocumentRegistry, createLanguageProject } from "@jsnb/language";

import type {
  SnapshotSync,
  WorkerData,
  WorkerReply,
  WorkerRequest,
  WorkerTask,
} from "./protocol.js";

/** The worker's start data, checked: the daemon sends `{ root, fallbackTypeRoots }`. */
function startData(value: unknown): WorkerData {
  const record: Record<string, unknown> =
    typeof value === "object" && value !== null ? { ...value } : {};
  const roots = Array.isArray(record.fallbackTypeRoots) ? record.fallbackTypeRoots : [];
  return {
    root: typeof record.root === "string" ? record.root : "/",
    fallbackTypeRoots: roots.filter((root): root is string => typeof root === "string"),
  };
}

type NotebookEntry = {
  readonly project: LanguageProject;
  readonly cells: Map<CellId, LanguageCell>;
  order: readonly CellId[];
};

const data = startData(workerData);
let documentRegistry = createDocumentRegistry(data.root);
const projects = new Map<string, NotebookEntry>();

function sameOrder(a: readonly CellId[], b: readonly CellId[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** The notebook's project, synced to the incoming snapshot or incremental delta. */
function projectOf(sync: SnapshotSync): LanguageProject {
  let entry = projects.get(sync.notebook);
  if (!entry) {
    entry = {
      project: createLanguageProject({ ...data, notebook: sync.notebook, documentRegistry }),
      cells: new Map(),
      order: [],
    };
    projects.set(sync.notebook, entry);
  }
  if ("delta" in sync) {
    const orderChanged = !sameOrder(entry.order, sync.order);
    if (sync.changed.length === 0 && !orderChanged && sync.env === undefined) {
      return entry.project;
    }
    for (const cell of sync.changed) entry.cells.set(cell.id, cell);
    const keep = new Set(sync.order);
    for (const id of entry.cells.keys()) if (!keep.has(id)) entry.cells.delete(id);
    entry.order = sync.order;
    const ordered: LanguageCell[] = [];
    for (const id of sync.order) {
      const cell = entry.cells.get(id);
      if (cell) ordered.push(cell);
    }
    entry.project.sync(ordered, sync.env);
    return entry.project;
  }
  entry.cells.clear();
  for (const cell of sync.cells) entry.cells.set(cell.id, cell);
  entry.order = sync.cells.map((cell) => cell.id);
  entry.project.sync(sync.cells, sync.env);
  return entry.project;
}

function answer(task: WorkerTask): unknown {
  if (task.op === "reset") {
    for (const entry of projects.values()) entry.project.dispose();
    projects.clear();
    documentRegistry = createDocumentRegistry(data.root);
    return null;
  }
  if (task.op === "close") {
    projects.get(task.notebook)?.project.dispose();
    projects.delete(task.notebook);
    return null;
  }
  const project = projectOf(task.snapshot);
  if (task.op === "diagnostics") return project.diagnostics(task.cell);
  if (task.op === "rename") return project.rename(task.cell, task.position, task.newName);
  if (task.op === "completionDetails")
    return project.completionDetails(task.cell, task.position, task.label);
  return project[task.query](task.cell, task.position);
}

parentPort?.on("message", (request: WorkerRequest) => {
  let reply: WorkerReply;
  try {
    reply = { id: request.id, ok: true, value: answer(request) };
  } catch (error) {
    reply = {
      id: request.id,
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
  parentPort?.postMessage(reply);
});
