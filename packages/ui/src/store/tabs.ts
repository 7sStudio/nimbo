// Multi-notebook tab state and switcher helpers: tracks the open notebooks of the workspace, keeps tab order steady
// across page navigations, switches/closes/creates notebooks against the daemon, and provides fuzzy matching for the
// Quick Switcher.
import type { NotebookEntry } from "@jsnb/core";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";

import { homePageUrl, notebookPageUrl } from "./address.js";
import { attempter, usePageReport } from "./attempt.js";
import { newPath, splitPath } from "./homeRows.js";
import { useNotebookStore } from "./notebook.js";
import { useSessionStore } from "./socket.js";
import { useUiStore } from "./ui.js";
import { useWorkspaceStore } from "./workspace.js";

export type NotebookTab = {
  readonly path: string;
  readonly label: string;
  readonly folder: string;
  readonly active: boolean;
  readonly dirty: boolean;
};

type Where = Pick<Location, "search">;
type Navigate = (url: string) => void;

const orderPrefix = "nimbo.tabOrder";

const orderKey = (root: string): string => (root === "" ? orderPrefix : `${orderPrefix}:${root}`);

/** Reads the persisted tab order from storage; returns an empty list when storage is absent or unreadable. */
export function readTabOrder(
  storage: Pick<Storage, "getItem"> | undefined,
  root = "",
): readonly string[] {
  try {
    const raw = storage?.getItem(orderKey(root));
    if (raw === null || raw === undefined) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item !== "");
  } catch {
    return [];
  }
}

/** Saves the tab order to storage so navigating between notebook pages keeps tabs in the same slots. */
export function writeTabOrder(
  storage: Pick<Storage, "setItem"> | undefined,
  order: readonly string[],
  root = "",
): void {
  try {
    storage?.setItem(orderKey(root), JSON.stringify(order));
  } catch {
    // Private browsing or blocked storage: tab order stays in memory for this page.
  }
}

/** Basename of a notebook path without its `.nimbo.ts` or `.jsnb` extension. */
export function tabLabel(path: string): string {
  const { name } = splitPath(path);
  for (const suffix of [".nimbo.ts", ".jsnb"] as const) {
    if (name.endsWith(suffix) && name.length > suffix.length) return name.slice(0, -suffix.length);
  }
  return name;
}

/** Folder portion of a notebook path (`""` for notebooks at the workspace root). */
export const tabFolder = (path: string): string => splitPath(path).folder;

/** Keeps previously ordered open paths in their existing positions and appends newly opened paths at the end. */
export function preserveOrder(
  openPaths: readonly string[],
  previousOrder: readonly string[],
): readonly string[] {
  const openSet = new Set(openPaths);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const path of previousOrder) {
    if (openSet.has(path) && !seen.has(path)) {
      seen.add(path);
      result.push(path);
    }
  }
  for (const path of openPaths) {
    if (!seen.has(path)) {
      seen.add(path);
      result.push(path);
    }
  }
  return result;
}

/** Builds the ordered tab list from workspace notebooks, always including the active notebook even before hydration. */
export function buildTabs(
  notebooks: readonly NotebookEntry[],
  currentPath: string,
  currentDirty: boolean,
  previousOrder: readonly string[],
): readonly NotebookTab[] {
  const openPaths: string[] = notebooks.filter((entry) => entry.open).map((entry) => entry.path);
  if (currentPath !== "" && !openPaths.includes(currentPath)) openPaths.push(currentPath);
  const ordered = preserveOrder(openPaths, previousOrder);
  return ordered.map((path) => ({
    path,
    label: tabLabel(path),
    folder: tabFolder(path),
    active: path === currentPath,
    dirty: path === currentPath && currentDirty,
  }));
}

/** Picks the tab to navigate to when closing the active tab: right neighbour first, else left, else null (go Home). */
export function adjacentTab(paths: readonly string[], closingPath: string): string | null {
  const at = paths.indexOf(closingPath);
  if (at === -1) return paths[0] ?? null;
  return paths[at + 1] ?? paths[at - 1] ?? null;
}

export type RenameResolution =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string };

const notebookExtensions = [".nimbo.ts", ".jsnb"] as const;
const illegalFilenamePunctuation = /[<>:"|?*]/u;

function hasIllegalNameChar(name: string): boolean {
  if (illegalFilenamePunctuation.test(name)) return true;
  for (const ch of name) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function notebookExtensionOf(path: string): ".nimbo.ts" | ".jsnb" {
  const { name } = splitPath(path);
  return name.endsWith(".jsnb") && name.length > ".jsnb".length ? ".jsnb" : ".nimbo.ts";
}

/** Validates an inline tab rename and builds the target path inside `oldPath`'s folder, preserving `.nimbo.ts`/`.jsnb`. */
export function resolveRenamedTabPath(oldPath: string, rawName: string): RenameResolution {
  const trimmed = rawName.trim();
  if (trimmed === "") return { ok: false, reason: "Notebook name cannot be empty." };
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return { ok: false, reason: "Notebook name cannot contain slashes." };
  }
  if (trimmed === "." || trimmed === ".." || trimmed.includes("..")) {
    return { ok: false, reason: 'Notebook name cannot contain "..".' };
  }
  if (hasIllegalNameChar(trimmed)) {
    return { ok: false, reason: "Notebook name contains invalid characters." };
  }
  const explicitExt = notebookExtensions.find((ext) => trimmed.endsWith(ext));
  const stem = explicitExt !== undefined ? trimmed.slice(0, -explicitExt.length).trim() : trimmed;
  if (stem === "" || stem === ".") {
    return { ok: false, reason: "Notebook name cannot be empty." };
  }
  const fileName =
    explicitExt !== undefined ? trimmed : `${trimmed}${notebookExtensionOf(oldPath)}`;
  const { folder } = splitPath(oldPath);
  return { ok: true, path: folder === "" ? fileName : `${folder}/${fileName}` };
}

/** Replaces `oldPath` with `newPath` in place inside `order`, keeping slot position and dropping duplicates. */
export function replaceTabOrder(
  order: readonly string[],
  oldPath: string,
  newPath: string,
): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const path of order) {
    const next = path === oldPath ? newPath : path;
    if (!seen.has(next)) {
      seen.add(next);
      result.push(next);
    }
  }
  return result;
}

/** Strips `.nimbo.ts` or `.jsnb` from a notebook path while keeping any folder prefix. */
function stripNotebookExt(path: string): string {
  for (const suffix of [".nimbo.ts", ".jsnb"] as const) {
    if (path.endsWith(suffix) && path.length > suffix.length) return path.slice(0, -suffix.length);
  }
  return path;
}

/** Normalises user input into a new `.nimbo.ts` (or `.jsnb`) notebook path, or null when empty/invalid. */
export function normalizeNewNotebookName(input: string): string | null {
  const trimmed = input.trim().replace(/^\/+|\/+$/gu, "");
  if (trimmed === "" || trimmed.includes("\\")) return null;
  const segments = trimmed.split("/");
  if (
    segments.some((segment) => {
      const part = segment.trim();
      return part === "" || part === "." || part === "..";
    })
  )
    return null;
  const last = segments.at(-1) ?? "";
  if (last === ".nimbo.ts" || last === ".jsnb") return null;
  return newPath(trimmed, "");
}

/** True when `query` already names an existing notebook by exact path or stem (with or without extension). */
export function matchesExistingNotebook(
  notebooks: readonly Pick<NotebookEntry, "path">[],
  query: string,
): boolean {
  const normalized = normalizeNewNotebookName(query);
  if (normalized === null) return false;
  const normalizedLower = normalized.toLowerCase();
  const trimmed = query.trim().replace(/^\/+|\/+$/gu, "");
  const trimmedLower = trimmed.toLowerCase();
  const explicitExt = trimmedLower.endsWith(".nimbo.ts") || trimmedLower.endsWith(".jsnb");
  return notebooks.some((entry) => {
    const entryLower = entry.path.toLowerCase();
    if (entryLower === normalizedLower) return true;
    if (explicitExt) return false;
    return (
      stripNotebookExt(entryLower) === trimmedLower ||
      tabLabel(entry.path).toLowerCase() === trimmedLower
    );
  });
}

/** Case-insensitive fuzzy match score (0 = no match, higher = better match: exact > prefix > substring > subsequence). */
export function fuzzyScore(query: string, target: string): number {
  const needle = query.trim().toLowerCase();
  if (needle === "") return 1;
  const hay = target.toLowerCase();
  if (hay === needle) return 1000;
  if (hay.startsWith(needle)) return 800 - Math.min(200, hay.length - needle.length);
  const subAt = hay.indexOf(needle);
  if (subAt !== -1) {
    const boundary = subAt === 0 || /[\s/._-]/u.test(hay[subAt - 1] ?? "");
    return (boundary ? 650 : 500) - Math.min(150, subAt);
  }
  let qi = 0;
  let score = 0;
  let consecutive = 0;
  for (let hi = 0; hi < hay.length && qi < needle.length; hi += 1) {
    if (hay[hi] === needle[qi]) {
      consecutive += 1;
      const boundary = hi === 0 || /[\s/._-]/u.test(hay[hi - 1] ?? "");
      score += 10 + consecutive * 4 + (boundary ? 12 : 0);
      qi += 1;
    } else {
      consecutive = 0;
    }
  }
  if (qi < needle.length) return 0;
  return Math.max(1, Math.min(450, score));
}

const sessionStore = (): Storage | undefined =>
  typeof sessionStorage === "undefined" ? undefined : sessionStorage;

const defaultNavigate: Navigate = (url) => {
  location.assign(url);
};

const defaultReplace: Navigate = (url) => {
  location.replace(url);
};

export const useTabsStore = defineStore("tabs", () => {
  const workspace = useWorkspaceStore();
  const notebook = useNotebookStore();
  const session = useSessionStore();
  const ui = useUiStore();
  const attempt = attempter(usePageReport());

  const root = computed(() => workspace.info?.root ?? "");
  const order = ref<readonly string[]>(readTabOrder(sessionStore(), root.value));
  const closing = ref<string | null>(null);
  const renaming = ref<string | null>(null);
  const creating = ref(false);
  const pendingRename = ref<{ readonly from: string; readonly to: string } | null>(null);

  const currentPath = computed(
    () =>
      notebook.mirror.notebook?.path ??
      (session.notebook !== "" ? session.notebook : (session.current?.notebook ?? "")),
  );

  // Reload the workspace-scoped tab order once workspace.info arrives so different workspaces never share tab order.
  watch(root, (nextRoot, prevRoot) => {
    if (nextRoot === "" || nextRoot === prevRoot) return;
    const stored = readTabOrder(sessionStore(), nextRoot);
    if (stored.length > 0) order.value = stored;
  });

  // Preserve tab position even when a notebook is renamed outside this tab bar (e.g. Home, CLI, or another tab).
  watch(
    () => session.current,
    (current, _prev, onCleanup) => {
      if (current === null) return;
      const stop = current.onWorkspaceEvent((event) => {
        if (event.type !== "notebook.moved") return;
        pendingRename.value = { from: event.data.path, to: event.data.to };
        const nextOrder = replaceTabOrder(order.value, event.data.path, event.data.to);
        writeTabOrder(sessionStore(), nextOrder, root.value);
      });
      onCleanup(stop);
    },
    { immediate: true },
  );

  const tabs = computed<readonly NotebookTab[]>(() => {
    const notebooks = workspace.info?.notebooks ?? [];
    const pending = pendingRename.value;
    const baseOrder =
      pending !== null && notebooks.some((entry) => entry.path === pending.to && entry.open)
        ? replaceTabOrder(order.value, pending.from, pending.to)
        : order.value;
    return buildTabs(
      notebooks,
      currentPath.value,
      notebook.mirror.notebook?.dirty === true,
      baseOrder,
    );
  });

  watch(
    tabs,
    (next) => {
      const nextPaths = next.map((tab) => tab.path);
      const same =
        nextPaths.length === order.value.length &&
        nextPaths.every((path, index) => path === order.value[index]);
      if (!same) order.value = nextPaths;
      const pending = pendingRename.value;
      if (pending !== null && nextPaths.includes(pending.to)) {
        pendingRename.value = null;
      }
      if (nextPaths.length > 0 && pendingRename.value === null) {
        writeTabOrder(sessionStore(), nextPaths, root.value);
      }
    },
    { immediate: true },
  );

  function switchTo(
    path: string,
    where: Where = location,
    navigate: Navigate = defaultNavigate,
  ): void {
    if (path === "" || path === currentPath.value) return;
    navigate(notebookPageUrl(path, where));
  }

  /** Opens a workspace notebook (starting its kernel when closed) and navigates to its page. */
  async function openNotebook(
    path: string,
    where: Where = location,
    navigate: Navigate = defaultNavigate,
  ): Promise<boolean> {
    if (path === "") return false;
    if (path === currentPath.value) return true;
    const entry = workspace.info?.notebooks.find((each) => each.path === path);
    if (entry?.open !== true) {
      const opened = await attempt(() => session.session().client.notebook.open({ path }));
      if (opened === undefined) return false;
    }
    const nextOrder = order.value.includes(path) ? order.value : [...order.value, path];
    order.value = nextOrder;
    writeTabOrder(sessionStore(), nextOrder, root.value);
    navigate(notebookPageUrl(path, where));
    return true;
  }

  /** Closes `path`; closing an inactive tab refreshes workspace notebooks in place, closing the active tab moves to an adjacent open tab or Home. */
  async function closeTab(
    path: string,
    where: Where = location,
    navigate: Navigate = defaultNavigate,
  ): Promise<boolean> {
    if (path === "" || closing.value === path) return false;
    const isActive = path === currentPath.value;
    const next = isActive
      ? adjacentTab(
          tabs.value.map((tab) => tab.path),
          path,
        )
      : null;
    closing.value = path;
    try {
      const closed = await attempt(() =>
        session.session().client.notebook.close({ notebook: path }),
      );
      if (closed === undefined) return false;
      const remaining = order.value.filter((each) => each !== path);
      order.value = remaining;
      writeTabOrder(sessionStore(), remaining, root.value);
      if (isActive) {
        navigate(next === null ? homePageUrl(where) : notebookPageUrl(next, where));
      } else {
        await workspace.refreshInfo();
      }
      return true;
    } finally {
      if (closing.value === path) closing.value = null;
    }
  }

  /** Creates a new `.nimbo.ts` notebook and navigates to it immediately. */
  async function createNotebook(
    rawName: string,
    where: Where = location,
    navigate: Navigate = defaultNavigate,
  ): Promise<boolean> {
    const path = normalizeNewNotebookName(rawName);
    if (path === null || creating.value) return false;
    creating.value = true;
    try {
      const created = await attempt(() => session.session().client.notebook.create({ path }));
      if (created === undefined) return false;
      const nextOrder = order.value.includes(path) ? order.value : [...order.value, path];
      order.value = nextOrder;
      writeTabOrder(sessionStore(), nextOrder, root.value);
      navigate(notebookPageUrl(path, where));
      return true;
    } finally {
      creating.value = false;
    }
  }

  const clearPendingRename = (from: string): void => {
    if (pendingRename.value?.from === from) pendingRename.value = null;
  };

  /** Renames `oldPath` within its folder, updating tab order in place and syncing the active notebook's URL. */
  async function renameTab(
    oldPath: string,
    rawName: string,
    where: Where = location,
    navigate: Navigate = defaultReplace,
  ): Promise<boolean> {
    if (oldPath === "" || renaming.value !== null) return false;
    const resolved = resolveRenamedTabPath(oldPath, rawName);
    if (!resolved.ok) {
      ui.toast({ kind: "error", title: "Invalid notebook name", text: resolved.reason });
      return false;
    }
    const nextPath = resolved.path;
    if (nextPath === oldPath) return true;

    const isActive = oldPath === currentPath.value;
    const previousOrder = order.value;
    const nextOrder = replaceTabOrder(previousOrder, oldPath, nextPath);
    renaming.value = oldPath;
    pendingRename.value = { from: oldPath, to: nextPath };
    // Persist the renamed slot before the RPC so an immediate `notebook.moved` reload preserves tab position.
    writeTabOrder(sessionStore(), nextOrder, root.value);
    try {
      const renamed = await attempt(() =>
        session.session().client.notebook.rename({ path: oldPath, to: nextPath }),
      );
      if (renamed === undefined) {
        clearPendingRename(oldPath);
        writeTabOrder(sessionStore(), previousOrder, root.value);
        return false;
      }
      writeTabOrder(sessionStore(), nextOrder, root.value);
      if (isActive) {
        navigate(notebookPageUrl(nextPath, where));
      } else {
        await workspace.refreshInfo();
        order.value = nextOrder;
        clearPendingRename(oldPath);
        writeTabOrder(sessionStore(), nextOrder, root.value);
      }
      return true;
    } finally {
      if (renaming.value === oldPath) renaming.value = null;
    }
  }

  return {
    tabs,
    currentPath,
    closing,
    renaming,
    creating,
    switchTo,
    openNotebook,
    closeTab,
    createNotebook,
    renameTab,
  };
});
