// Unit and component tests for multi-notebook tabs, center-column workbench layout, Quick Switcher search-or-create flows, and keyboard bindings.
import { connectSocket } from "@jsnb/client";
import type { OpenSocket } from "@jsnb/client";
import type { NotebookEntry } from "@jsnb/core";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import NotebookTabs from "../app/NotebookTabs.vue";
import Workbench from "../app/Workbench.vue";
import { createDispatcher, dispatcherKey } from "../commands/dispatch.js";
import { cellOf, showNotebook } from "../fixtures/panels.js";
import { keysFor } from "../keyboard/keymap.js";
import { createShortcuts } from "../keyboard/useShortcuts.js";
import QuickSwitcher from "../overlays/QuickSwitcher.vue";
import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import { useSessionStore } from "./socket.js";
import { useUiStore } from "./ui.js";
import { useWorkspaceStore } from "./workspace.js";
import {
  adjacentTab,
  buildTabs,
  fuzzyScore,
  matchesExistingNotebook,
  normalizeNewNotebookName,
  preserveOrder,
  readTabOrder,
  replaceTabOrder,
  resolveRenamedTabPath,
  tabFolder,
  tabLabel,
  useTabsStore,
  writeTabOrder,
} from "./tabs.js";

const entry = (path: string, open: boolean): NotebookEntry => ({
  path,
  open,
  modifiedAt: "2026-12-11T00:00:00Z",
  bytes: 120,
});

const workspaceInfo = (notebooks: readonly NotebookEntry[]) => ({
  root: "/tmp/ws",
  apiVersion: 1,
  serverVersion: "0.0.0",
  nodeVersion: "24.0.0",
  pid: 1234,
  startedAt: "2026-12-11T00:00:00Z",
  notebooks,
});

let uiRoot: HTMLDivElement | null = null;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setActivePinia(createPinia());
  uiRoot = document.createElement("div");
  uiRoot.className = "jsnb-ui";
  document.body.append(uiRoot);
});

afterEach(() => {
  useSessionStore().stop();
  vi.restoreAllMocks();
  uiRoot?.remove();
  uiRoot = null;
});

type RpcRequest = {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
};

type RpcReply =
  | { readonly result: unknown }
  | {
      readonly error: { readonly code: number; readonly message: string; readonly data?: unknown };
    };

function parseRpcRequest(raw: string): RpcRequest {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) return {};
  return {
    id: Reflect.get(parsed, "id"),
    method: Reflect.get(parsed, "method"),
    params: Reflect.get(parsed, "params"),
  };
}

/** Starts a real SocketClient session backed by an in-memory JSON-RPC handler. */
async function startMockSession(
  notebookPath: string,
  handler: (method: string, params: unknown) => Promise<RpcReply> | RpcReply,
): Promise<void> {
  const open: OpenSocket = (_url, events) => {
    queueMicrotask(() => {
      events.open();
    });
    return {
      send: (text) => {
        const { id, method, params } = parseRpcRequest(text);
        if (typeof method !== "string" || id === undefined) return;
        const replyPromise =
          method === "events.subscribe"
            ? Promise.resolve<RpcReply>({ result: { seq: 0 } })
            : Promise.resolve(handler(method, params));
        void replyPromise.then((reply) => {
          events.message(JSON.stringify({ jsonrpc: "2.0", id, ...reply }));
        });
      },
      close: () => undefined,
    };
  };
  const client = connectSocket({
    url: "http://127.0.0.1:0",
    token: "test-token",
    client: "ui",
    openSocket: open,
  });
  await useSessionStore().start(client, notebookPath, () => undefined);
}

describe("tab helpers", () => {
  it("strips .nimbo.ts and .jsnb extensions for labels and extracts folders", () => {
    expect(tabLabel("analysis.nimbo.ts")).toBe("analysis");
    expect(tabLabel("reports/q4/revenue.nimbo.ts")).toBe("revenue");
    expect(tabLabel("legacy.jsnb")).toBe("legacy");
    expect(tabLabel(".nimbo.ts")).toBe(".nimbo.ts");
    expect(tabFolder("analysis.nimbo.ts")).toBe("");
    expect(tabFolder("reports/q4/revenue.nimbo.ts")).toBe("reports/q4");
  });

  it("preserves existing tab order and appends newly opened notebooks at the end", () => {
    expect(
      preserveOrder(
        ["a.nimbo.ts", "b.nimbo.ts", "c.nimbo.ts"],
        ["c.nimbo.ts", "gone.nimbo.ts", "a.nimbo.ts"],
      ),
    ).toEqual(["c.nimbo.ts", "a.nimbo.ts", "b.nimbo.ts"]);
  });

  it("always includes the current notebook even before workspace.info hydrates and marks dirty only on active tab", () => {
    const preHydrate = buildTabs([], "active.nimbo.ts", true, []);
    expect(preHydrate).toEqual([
      {
        path: "active.nimbo.ts",
        label: "active",
        folder: "",
        active: true,
        dirty: true,
      },
    ]);

    const hydrated = buildTabs(
      [entry("a.nimbo.ts", true), entry("closed.nimbo.ts", false), entry("sub/b.nimbo.ts", true)],
      "sub/b.nimbo.ts",
      true,
      ["sub/b.nimbo.ts", "a.nimbo.ts"],
    );
    expect(hydrated).toEqual([
      { path: "sub/b.nimbo.ts", label: "b", folder: "sub", active: true, dirty: true },
      { path: "a.nimbo.ts", label: "a", folder: "", active: false, dirty: false },
    ]);
  });

  it("picks the right neighbour, then left, then null when closing the active tab", () => {
    const tabs = ["a.nimbo.ts", "b.nimbo.ts", "c.nimbo.ts"];
    expect(adjacentTab(tabs, "a.nimbo.ts")).toBe("b.nimbo.ts");
    expect(adjacentTab(tabs, "b.nimbo.ts")).toBe("c.nimbo.ts");
    expect(adjacentTab(tabs, "c.nimbo.ts")).toBe("b.nimbo.ts");
    expect(adjacentTab(["only.nimbo.ts"], "only.nimbo.ts")).toBeNull();
  });

  it("normalizes new notebook names and rejects invalid segments or empty stems", () => {
    expect(normalizeNewNotebookName("scratch")).toBe("scratch.nimbo.ts");
    expect(normalizeNewNotebookName("  reports/q4  ")).toBe("reports/q4.nimbo.ts");
    expect(normalizeNewNotebookName("demo.nimbo.ts")).toBe("demo.nimbo.ts");
    expect(normalizeNewNotebookName("old.jsnb")).toBe("old.jsnb");
    expect(normalizeNewNotebookName("   ")).toBeNull();
    expect(normalizeNewNotebookName(".nimbo.ts")).toBeNull();
    expect(normalizeNewNotebookName("sub/.nimbo.ts")).toBeNull();
    expect(normalizeNewNotebookName("sub/.jsnb")).toBeNull();
    expect(normalizeNewNotebookName("a/ /b")).toBeNull();
    expect(normalizeNewNotebookName("../escape")).toBeNull();
    expect(normalizeNewNotebookName("a/../b")).toBeNull();
    expect(normalizeNewNotebookName("a\\b")).toBeNull();
  });

  it("detects exact matches against existing notebook paths and stems", () => {
    const existing = [
      entry("alpha.nimbo.ts", true),
      entry("sub/metrics.nimbo.ts", false),
      entry("legacy.jsnb", false),
    ];
    expect(matchesExistingNotebook(existing, "alpha")).toBe(true);
    expect(matchesExistingNotebook(existing, "alpha.nimbo.ts")).toBe(true);
    expect(matchesExistingNotebook(existing, "ALPHA")).toBe(true);
    expect(matchesExistingNotebook(existing, "sub/metrics")).toBe(true);
    expect(matchesExistingNotebook(existing, "sub/metrics.nimbo.ts")).toBe(true);
    expect(matchesExistingNotebook(existing, "metrics")).toBe(true);
    expect(matchesExistingNotebook(existing, "metrics.nimbo.ts")).toBe(false);
    expect(matchesExistingNotebook(existing, "legacy")).toBe(true);
    expect(matchesExistingNotebook(existing, "legacy.jsnb")).toBe(true);
    expect(matchesExistingNotebook(existing, "alp")).toBe(false);
    expect(matchesExistingNotebook(existing, "scratch")).toBe(false);
  });

  it("ranks exact > prefix > substring > subsequence and rejects non-matches", () => {
    const exact = fuzzyScore("sales", "sales");
    const prefix = fuzzyScore("sales", "sales-report");
    const sub = fuzzyScore("sales", "q4-sales-report");
    const fuzzy = fuzzyScore("sr", "sales-report");
    const miss = fuzzyScore("xyz", "sales-report");
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(sub);
    expect(sub).toBeGreaterThan(fuzzy);
    expect(fuzzy).toBeGreaterThan(0);
    expect(miss).toBe(0);
  });

  it("persists and restores tab order safely per workspace root", () => {
    writeTabOrder(sessionStorage, ["b.nimbo.ts", "a.nimbo.ts"], "/ws/one");
    expect(readTabOrder(sessionStorage, "/ws/one")).toEqual(["b.nimbo.ts", "a.nimbo.ts"]);
    expect(readTabOrder(sessionStorage, "/ws/two")).toEqual([]);
  });

  it("resolves renamed tab paths while preserving folder prefix and extension, and rejects invalid names", () => {
    expect(resolveRenamedTabPath("sub/alpha.nimbo.ts", "beta")).toEqual({
      ok: true,
      path: "sub/beta.nimbo.ts",
    });
    expect(resolveRenamedTabPath("sub/alpha.nimbo.ts", "  beta.nimbo.ts  ")).toEqual({
      ok: true,
      path: "sub/beta.nimbo.ts",
    });
    expect(resolveRenamedTabPath("sub/legacy.jsnb", "modern")).toEqual({
      ok: true,
      path: "sub/modern.jsnb",
    });
    expect(resolveRenamedTabPath("sub/legacy.jsnb", "modern.nimbo.ts")).toEqual({
      ok: true,
      path: "sub/modern.nimbo.ts",
    });
    expect(resolveRenamedTabPath("alpha.nimbo.ts", "v1.2-report")).toEqual({
      ok: true,
      path: "v1.2-report.nimbo.ts",
    });

    for (const bad of [
      "",
      "   ",
      "../evil",
      "..",
      ".",
      "a/b",
      "a\\b",
      ".nimbo.ts",
      ".jsnb",
      "bad:name",
      "bad*name",
      "bad\0name",
    ]) {
      expect(resolveRenamedTabPath("sub/alpha.nimbo.ts", bad).ok).toBe(false);
    }
  });

  it("replaces a renamed path in place inside tab order without duplicates", () => {
    expect(
      replaceTabOrder(
        ["a.nimbo.ts", "sub/alpha.nimbo.ts", "c.nimbo.ts"],
        "sub/alpha.nimbo.ts",
        "sub/beta.nimbo.ts",
      ),
    ).toEqual(["a.nimbo.ts", "sub/beta.nimbo.ts", "c.nimbo.ts"]);
  });
});

describe("Quick Switcher keybinding", () => {
  it("binds Mod+P to ui.switcher.open without conflicting with Mod+Shift+P palette", () => {
    expect(keysFor("ui.switcher.open")).toBe("Mod+P");
    const dispatcher = createDispatcher();
    const ui = useUiStore();

    const macHandle = createShortcuts(dispatcher, { mac: true });
    const cmdP = new KeyboardEvent("keydown", { code: "KeyP", key: "p", metaKey: true });
    Object.defineProperty(cmdP, "target", { value: document.body });
    expect(macHandle(cmdP)).toBe(true);
    expect(ui.overlay).toEqual({ kind: "quickSwitcher" });
    expect(ui.palette.open).toBe(false);

    const esc = new KeyboardEvent("keydown", { code: "Escape", key: "Escape" });
    Object.defineProperty(esc, "target", { value: document.body });
    expect(macHandle(esc)).toBe(true);
    expect(ui.overlay).toBeNull();

    const cmdShiftP = new KeyboardEvent("keydown", {
      code: "KeyP",
      key: "p",
      metaKey: true,
      shiftKey: true,
    });
    Object.defineProperty(cmdShiftP, "target", { value: document.body });
    expect(macHandle(cmdShiftP)).toBe(true);
    expect(ui.palette.open).toBe(true);
    expect(ui.overlay).toBeNull();

    ui.closePalette();
    const linuxHandle = createShortcuts(dispatcher, { mac: false });
    const ctrlP = new KeyboardEvent("keydown", { code: "KeyP", key: "p", ctrlKey: true });
    Object.defineProperty(ctrlP, "target", { value: document.body });
    expect(linuxHandle(ctrlP)).toBe(true);
    expect(ui.overlay).toEqual({ kind: "quickSwitcher" });
  });
});

describe("Workbench center-column tabs layout", () => {
  it("renders #tabs inside the center column right above #toolbar without adding a full-width shell row", () => {
    const wrapper = mount({
      components: { TooltipProvider, Workbench },
      template: `<TooltipProvider>
        <Workbench>
          <template #top><div data-marker="top" /></template>
          <template #banners><div data-marker="banners" /></template>
          <template #rail><div data-marker="rail" /></template>
          <template #side><div data-marker="side" /></template>
          <template #tabs><div data-marker="tabs" /></template>
          <template #toolbar><div data-marker="toolbar" /></template>
          <template #page><div data-marker="page" /></template>
          <template #bottom><div data-marker="bottom" /></template>
          <template #inspector><div data-marker="inspector" /></template>
          <template #inspector-rail><div data-marker="inspector-rail" /></template>
          <template #footer><div data-marker="footer" /></template>
        </Workbench>
      </TooltipProvider>`,
    });

    const shell = wrapper.find('[data-slot="shell"]');
    expect(shell.classes()).toContain(
      "ui:grid-rows-[var(--nimbo-bar)_auto_minmax(0,1fr)_var(--nimbo-footer)]",
    );
    expect(shell.element.children).toHaveLength(4);

    const body = wrapper.find('[data-slot="body"]');
    const tabsEl = wrapper.find('[data-marker="tabs"]').element;
    const toolbarEl = wrapper.find('[data-marker="toolbar"]').element;
    const pageEl = wrapper.find("#page").element;

    expect(body.element.contains(tabsEl)).toBe(true);
    expect(tabsEl.parentElement).toBe(toolbarEl.parentElement);
    expect(tabsEl.parentElement).toBe(pageEl.parentElement);
    expect(tabsEl.nextElementSibling).toBe(toolbarEl);
    wrapper.unmount();
  });
});

describe("NotebookTabs and QuickSwitcher components", () => {
  it("renders open notebook tabs, active state, dirty indicator, and dispatches ui.switcher.open from +", async () => {
    const workspace = useWorkspaceStore();
    workspace.info = workspaceInfo([
      entry("alpha.nimbo.ts", true),
      entry("sub/beta.nimbo.ts", true),
      entry("closed.nimbo.ts", false),
    ]);
    const notebook = showNotebook([cellOf("c_1", "const x = 1;")]);
    if (notebook.mirror.notebook !== null) {
      notebook.mirror = {
        ...notebook.mirror,
        notebook: { ...notebook.mirror.notebook, path: "sub/beta.nimbo.ts", dirty: true },
      };
    }

    const commands: string[] = [];
    const tabsWrapper = mount(
      {
        components: { TooltipProvider, NotebookTabs },
        template:
          '<TooltipProvider><NotebookTabs :mac="true" @command="onCommand" /></TooltipProvider>',
        methods: {
          onCommand(id: string) {
            commands.push(id);
          },
        },
      },
      { attachTo: document.body },
    );

    const tabs = tabsWrapper.findAll('[data-part="notebook-tab"]');
    expect(tabs).toHaveLength(2);
    expect(tabs.map((el) => el.attributes("data-notebook"))).toEqual([
      "alpha.nimbo.ts",
      "sub/beta.nimbo.ts",
    ]);
    expect(tabs[1]?.attributes("data-active")).toBe("true");
    const dirtyDot = tabs[1]?.find('[data-part="tab-dirty"]');
    expect(dirtyDot?.exists()).toBe(true);
    expect(dirtyDot?.classes()).toContain("ui:text-muted");
    expect(dirtyDot?.attributes("title")).toBe("Unsaved changes");
    expect(tabs[0]?.find('[data-part="tab-dirty"]').exists()).toBe(false);

    expect(tabsWrapper.find('[data-part="tab-new-input"]').exists()).toBe(false);
    expect(tabsWrapper.find('[data-part="tab-switcher"]').exists()).toBe(false);

    await tabsWrapper.find('[data-part="tab-new"]').trigger("click");
    expect(commands).toEqual(["ui.switcher.open"]);
    tabsWrapper.unmount();
  });

  it("supports unified search-or-create in QuickSwitcher: primary Create on 0 notebook matches, trailing Create when notebooks match, hidden on exact/invalid", async () => {
    const workspace = useWorkspaceStore();
    workspace.info = workspaceInfo([
      entry("zeta.nimbo.ts", false),
      entry("alpha.nimbo.ts", true),
      entry("sub/metrics.nimbo.ts", false),
    ]);
    const notebook = showNotebook([
      cellOf("c_md", "# Quarterly Revenue", { type: "markdown" }),
      cellOf("c_srv", "const total = 42;", { type: "server" }),
    ]);
    if (notebook.mirror.notebook !== null) {
      notebook.mirror = {
        ...notebook.mirror,
        notebook: { ...notebook.mirror.notebook, path: "alpha.nimbo.ts" },
      };
    }

    const ui = useUiStore();
    const tabsStore = useTabsStore();
    const createSpy = vi.spyOn(tabsStore, "createNotebook").mockResolvedValue(true);
    const dispatcher = createDispatcher();
    const overlay = { kind: "quickSwitcher" } as const;
    ui.overlay = overlay;

    const wrapper = mount(QuickSwitcher, {
      props: { overlay },
      global: { provide: { [dispatcherKey]: dispatcher } },
      attachTo: document.body,
    });
    await nextTick();

    const input = document.body.querySelector<HTMLInputElement>('[data-part="switcher-input"]');
    expect(input).not.toBeNull();
    expect(input?.placeholder).toContain("create");

    const setQuery = async (value: string) => {
      if (input !== null) {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await nextTick();
    };

    // Open notebook sorted first and badged Open
    const nbRows = [
      ...document.body.querySelectorAll<HTMLElement>(
        '[data-part="switcher-notebooks"] [data-part="switcher-option"]',
      ),
    ];
    expect(nbRows.map((el) => el.dataset.notebook)).toEqual([
      "alpha.nimbo.ts",
      "sub/metrics.nimbo.ts",
      "zeta.nimbo.ts",
    ]);
    expect(nbRows[0]?.querySelector('[data-part="switcher-open-badge"]')?.textContent.trim()).toBe(
      "Open",
    );

    // ArrowDown / ArrowUp moves highlight across options
    input?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await nextTick();
    expect(nbRows[1]?.dataset.highlighted).toBe("true");
    input?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await nextTick();
    expect(nbRows[0]?.dataset.highlighted).toBe("true");

    // Partial match against an existing notebook: matching notebook is first/highlighted, Create sits at the end
    await setQuery("alp");
    const partialOptions = [
      ...document.body.querySelectorAll<HTMLElement>('#quick-switcher-list [role="option"]'),
    ];
    expect(partialOptions[0]?.dataset.notebook).toBe("alpha.nimbo.ts");
    expect(partialOptions[0]?.dataset.highlighted).toBe("true");
    const trailingCreate = partialOptions.at(-1);
    expect(trailingCreate?.dataset.part).toBe("switcher-create");
    expect(trailingCreate?.textContent).toContain('Create "alp.nimbo.ts"');

    // Exact match against existing notebook path or stem hides Create
    await setQuery("alpha");
    expect(document.body.querySelector('[data-part="switcher-create"]')).toBeNull();
    await setQuery("alpha.nimbo.ts");
    expect(document.body.querySelector('[data-part="switcher-create"]')).toBeNull();
    await setQuery("metrics");
    expect(document.body.querySelector('[data-part="switcher-create"]')).toBeNull();

    // Traversal or empty stem hides Create
    await setQuery("../escape");
    expect(document.body.querySelector('[data-part="switcher-create"]')).toBeNull();
    await setQuery(".nimbo.ts");
    expect(document.body.querySelector('[data-part="switcher-create"]')).toBeNull();

    // 0 matching notebooks + 1 matching heading: Create is primary/first, ArrowDown reaches heading
    await setQuery("Quarterly");
    const headingQueryOptions = [
      ...document.body.querySelectorAll<HTMLElement>('#quick-switcher-list [role="option"]'),
    ];
    expect(headingQueryOptions).toHaveLength(2);
    expect(headingQueryOptions[0]?.dataset.part).toBe("switcher-create");
    expect(headingQueryOptions[0]?.dataset.highlighted).toBe("true");
    expect(headingQueryOptions[0]?.textContent).toContain('Create "Quarterly.nimbo.ts"');
    expect(headingQueryOptions[1]?.dataset.cellTarget).toBe("c_md");

    // 0 matches total: Create is highlighted first and Enter creates & closes immediately
    await setQuery("scratch");
    const createOnly = document.body.querySelector<HTMLElement>('[data-part="switcher-create"]');
    expect(createOnly).not.toBeNull();
    expect(createOnly?.dataset.highlighted).toBe("true");
    expect(createOnly?.textContent).toContain('Create "scratch.nimbo.ts"');

    input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await nextTick();
    expect(createSpy).toHaveBeenCalledWith("scratch.nimbo.ts");
    expect(ui.overlay).toBeNull();

    wrapper.unmount();
  });

  it("navigates to a matching heading via ArrowDown + Enter when 0 notebooks match", async () => {
    const workspace = useWorkspaceStore();
    workspace.info = workspaceInfo([entry("alpha.nimbo.ts", true)]);
    const notebook = showNotebook([cellOf("c_md", "# Quarterly Revenue", { type: "markdown" })]);
    if (notebook.mirror.notebook !== null) {
      notebook.mirror = {
        ...notebook.mirror,
        notebook: { ...notebook.mirror.notebook, path: "alpha.nimbo.ts" },
      };
    }

    const ui = useUiStore();
    const dispatcher = createDispatcher();
    const overlay = { kind: "quickSwitcher" } as const;
    ui.overlay = overlay;

    const wrapper = mount(QuickSwitcher, {
      props: { overlay },
      global: { provide: { [dispatcherKey]: dispatcher } },
      attachTo: document.body,
    });
    await nextTick();

    const input = document.body.querySelector<HTMLInputElement>('[data-part="switcher-input"]');
    if (input !== null) {
      input.value = "Quarterly";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await nextTick();

    input?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await nextTick();
    input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await nextTick();
    expect(ui.selected).toBe("c_md");
    expect(ui.overlay).toBeNull();

    wrapper.unmount();
  });

  it("creates a new notebook when clicking the trailing Create option below matching notebooks", async () => {
    const workspace = useWorkspaceStore();
    workspace.info = workspaceInfo([entry("alpha.nimbo.ts", true)]);
    const notebook = showNotebook([cellOf("c_1", "const x = 1;")]);
    if (notebook.mirror.notebook !== null) {
      notebook.mirror = {
        ...notebook.mirror,
        notebook: { ...notebook.mirror.notebook, path: "alpha.nimbo.ts" },
      };
    }

    const ui = useUiStore();
    const tabsStore = useTabsStore();
    const createSpy = vi.spyOn(tabsStore, "createNotebook").mockResolvedValue(true);
    const dispatcher = createDispatcher();
    const overlay = { kind: "quickSwitcher" } as const;
    ui.overlay = overlay;

    const wrapper = mount(QuickSwitcher, {
      props: { overlay },
      global: { provide: { [dispatcherKey]: dispatcher } },
      attachTo: document.body,
    });
    await nextTick();

    const input = document.body.querySelector<HTMLInputElement>('[data-part="switcher-input"]');
    if (input !== null) {
      input.value = "alp";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await nextTick();

    const createBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-part="switcher-create"]',
    );
    expect(createBtn).not.toBeNull();
    expect(createBtn?.dataset.highlighted).toBeUndefined();
    createBtn?.click();
    await nextTick();

    expect(createSpy).toHaveBeenCalledWith("alp.nimbo.ts");
    expect(ui.overlay).toBeNull();

    wrapper.unmount();
  });

  it("navigates to notebookPageUrl when switching tabs", () => {
    const notebook = showNotebook([cellOf("c_1", "1")]);
    if (notebook.mirror.notebook !== null) {
      notebook.mirror = {
        ...notebook.mirror,
        notebook: { ...notebook.mirror.notebook, path: "a.nimbo.ts" },
      };
    }
    const tabs = useTabsStore();
    const visited: string[] = [];
    tabs.switchTo("b.nimbo.ts", { search: "?token=abc" }, (url) => {
      visited.push(url);
    });
    expect(visited).toEqual(["/ui/b.nimbo.ts?token=abc"]);
  });
});

describe("inline tab renaming", () => {
  it("opens [data-part=tab-rename-input] with data-keys=capture, focused and selected on double-click, and blocks global shortcuts", async () => {
    const workspace = useWorkspaceStore();
    workspace.info = workspaceInfo([
      entry("alpha.nimbo.ts", true),
      entry("sub/beta.nimbo.ts", true),
    ]);
    const notebook = showNotebook([cellOf("c_1", "const x = 1;")]);
    if (notebook.mirror.notebook !== null) {
      notebook.mirror = {
        ...notebook.mirror,
        notebook: { ...notebook.mirror.notebook, path: "sub/beta.nimbo.ts" },
      };
    }

    const wrapper = mount(
      {
        components: { TooltipProvider, NotebookTabs },
        template: '<TooltipProvider><NotebookTabs :mac="true" /></TooltipProvider>',
      },
      { attachTo: document.body },
    );

    const betaTab = wrapper.find('[data-notebook="sub/beta.nimbo.ts"]');
    await betaTab.find('[data-part="tab-label"]').trigger("dblclick");
    await nextTick();

    const inputWrapper = betaTab.find('[data-part="tab-rename-input"]');
    expect(inputWrapper.exists()).toBe(true);
    expect(inputWrapper.attributes("data-keys")).toBe("capture");
    const inputEl = inputWrapper.element;
    expect(inputEl).toBeInstanceOf(HTMLInputElement);
    if (inputEl instanceof HTMLInputElement) {
      expect(inputEl.value).toBe("beta");
      expect(document.activeElement).toBe(inputEl);
      expect(inputEl.selectionStart).toBe(0);
      expect(inputEl.selectionEnd).toBe("beta".length);
    }

    // Global shortcuts must not fire while typing inside the inline rename input.
    const dispatcher = createDispatcher();
    const ui = useUiStore();
    const handle = createShortcuts(dispatcher, { mac: true });
    const cmdP = new KeyboardEvent("keydown", { code: "KeyP", key: "p", metaKey: true });
    Object.defineProperty(cmdP, "target", { value: inputEl });
    expect(handle(cmdP)).toBe(false);
    expect(ui.overlay).toBeNull();

    wrapper.unmount();
  });

  it("commits rename on Enter, preserves folder prefix and extension, updates tab order in place, and closes input", async () => {
    let notebooks: readonly NotebookEntry[] = [
      entry("first.nimbo.ts", true),
      entry("sub/alpha.nimbo.ts", true),
      entry("last.nimbo.ts", true),
    ];
    const renameCalls: unknown[] = [];
    await startMockSession("first.nimbo.ts", (method, params) => {
      if (method === "notebook.rename") {
        renameCalls.push(params);
        notebooks = [
          entry("first.nimbo.ts", true),
          entry("sub/beta.nimbo.ts", true),
          entry("last.nimbo.ts", true),
        ];
        return { result: {} };
      }
      if (method === "workspace.info") {
        return { result: workspaceInfo(notebooks) };
      }
      return { result: {} };
    });

    const workspace = useWorkspaceStore();
    workspace.info = workspaceInfo(notebooks);
    const notebook = showNotebook([cellOf("c_1", "1")]);
    if (notebook.mirror.notebook !== null) {
      notebook.mirror = {
        ...notebook.mirror,
        notebook: { ...notebook.mirror.notebook, path: "first.nimbo.ts" },
      };
    }

    const wrapper = mount(
      {
        components: { TooltipProvider, NotebookTabs },
        template: '<TooltipProvider><NotebookTabs :mac="true" /></TooltipProvider>',
      },
      { attachTo: document.body },
    );

    const alphaTab = wrapper.find('[data-notebook="sub/alpha.nimbo.ts"]');
    await alphaTab.find('[data-part="tab-label"]').trigger("dblclick");
    await nextTick();

    const input = alphaTab.find('[data-part="tab-rename-input"]');
    await input.setValue("beta");
    await input.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => {
      expect(wrapper.find('[data-part="tab-rename-input"]').exists()).toBe(false);
    });

    expect(renameCalls).toEqual([{ path: "sub/alpha.nimbo.ts", to: "sub/beta.nimbo.ts" }]);
    expect(readTabOrder(sessionStorage, "/tmp/ws")).toEqual([
      "first.nimbo.ts",
      "sub/beta.nimbo.ts",
      "last.nimbo.ts",
    ]);
    expect(
      wrapper.findAll('[data-part="notebook-tab"]').map((el) => el.attributes("data-notebook")),
    ).toEqual(["first.nimbo.ts", "sub/beta.nimbo.ts", "last.nimbo.ts"]);

    wrapper.unmount();
  });

  it("cancels on Escape without renaming, treats unchanged name as a no-op, and rejects invalid names with a toast", async () => {
    const renameCalls: unknown[] = [];
    await startMockSession("sub/alpha.nimbo.ts", (method, params) => {
      if (method === "notebook.rename") renameCalls.push(params);
      return { result: {} };
    });

    const workspace = useWorkspaceStore();
    workspace.info = workspaceInfo([entry("sub/alpha.nimbo.ts", true)]);
    const notebook = showNotebook([cellOf("c_1", "1")]);
    if (notebook.mirror.notebook !== null) {
      notebook.mirror = {
        ...notebook.mirror,
        notebook: { ...notebook.mirror.notebook, path: "sub/alpha.nimbo.ts" },
      };
    }

    const ui = useUiStore();
    const wrapper = mount(
      {
        components: { TooltipProvider, NotebookTabs },
        template: '<TooltipProvider><NotebookTabs :mac="true" /></TooltipProvider>',
      },
      { attachTo: document.body },
    );

    // Escape cancels without calling rename.
    await wrapper.find('[data-part="tab-label"]').trigger("dblclick");
    await nextTick();
    await wrapper.find('[data-part="tab-rename-input"]').setValue("gamma");
    await wrapper.find('[data-part="tab-rename-input"]').trigger("keydown", { key: "Escape" });
    await nextTick();
    expect(wrapper.find('[data-part="tab-rename-input"]').exists()).toBe(false);
    expect(renameCalls).toEqual([]);

    // Unchanged name is a no-op and closes the input.
    await wrapper.find('[data-part="tab-label"]').trigger("dblclick");
    await nextTick();
    await wrapper.find('[data-part="tab-rename-input"]').trigger("keydown", { key: "Enter" });
    await nextTick();
    expect(wrapper.find('[data-part="tab-rename-input"]').exists()).toBe(false);
    expect(renameCalls).toEqual([]);
    expect(ui.toasts).toHaveLength(0);

    // Invalid name shows an error toast, keeps the input open, and never calls rename.
    await wrapper.find('[data-part="tab-label"]').trigger("dblclick");
    await nextTick();
    await wrapper.find('[data-part="tab-rename-input"]').setValue("../evil");
    await wrapper.find('[data-part="tab-rename-input"]').trigger("keydown", { key: "Enter" });
    await nextTick();
    expect(wrapper.find('[data-part="tab-rename-input"]').exists()).toBe(true);
    expect(renameCalls).toEqual([]);
    expect(ui.toasts.some((toast) => toast.kind === "error")).toBe(true);

    // Blurring an empty draft cancels cleanly without calling rename.
    await wrapper.find('[data-part="tab-rename-input"]').setValue("   ");
    await wrapper.find('[data-part="tab-rename-input"]').trigger("blur");
    await nextTick();
    expect(wrapper.find('[data-part="tab-rename-input"]').exists()).toBe(false);
    expect(renameCalls).toEqual([]);

    wrapper.unmount();
  });

  it("navigates active tab URL cleanly, disables input while in flight, and restores tab order on RPC error", async () => {
    const pendingReplies: ((reply: RpcReply) => void)[] = [];
    await startMockSession("sub/alpha.nimbo.ts", (method) => {
      if (method === "notebook.rename") {
        return new Promise<RpcReply>((resolve) => {
          pendingReplies.push(resolve);
        });
      }
      return { result: {} };
    });

    const workspace = useWorkspaceStore();
    workspace.info = workspaceInfo([
      entry("first.nimbo.ts", true),
      entry("sub/alpha.nimbo.ts", true),
    ]);
    const notebook = showNotebook([cellOf("c_1", "1")]);
    if (notebook.mirror.notebook !== null) {
      notebook.mirror = {
        ...notebook.mirror,
        notebook: { ...notebook.mirror.notebook, path: "sub/alpha.nimbo.ts" },
      };
    }

    const tabs = useTabsStore();
    const ui = useUiStore();
    const visited: string[] = [];

    // Failure restores tab order and surfaces a toast.
    const failedCall = tabs.renameTab(
      "sub/alpha.nimbo.ts",
      "taken",
      { search: "?token=xyz" },
      (url) => {
        visited.push(url);
      },
    );
    expect(tabs.renaming).toBe("sub/alpha.nimbo.ts");
    await vi.waitFor(() => {
      expect(pendingReplies).toHaveLength(1);
    });
    pendingReplies.shift()?.({
      error: {
        code: 1002,
        message: "sub/taken.nimbo.ts already exists.",
        data: { name: "NotebookExists", path: "sub/taken.nimbo.ts" },
      },
    });
    expect(await failedCall).toBe(false);
    expect(tabs.renaming).toBeNull();
    expect(visited).toEqual([]);
    expect(readTabOrder(sessionStorage, "/tmp/ws")).toEqual([
      "first.nimbo.ts",
      "sub/alpha.nimbo.ts",
    ]);
    expect(ui.toasts.some((toast) => toast.kind === "error")).toBe(true);

    // Success on active tab updates sessionStorage in place and navigates to the new notebook URL.
    const wrapper = mount(
      {
        components: { TooltipProvider, NotebookTabs },
        template: '<TooltipProvider><NotebookTabs :mac="true" /></TooltipProvider>',
      },
      { attachTo: document.body },
    );
    const alphaTab = wrapper.find('[data-notebook="sub/alpha.nimbo.ts"]');
    await alphaTab.find('[data-part="tab-label"]').trigger("dblclick");
    await nextTick();

    const successCall = tabs.renameTab(
      "sub/alpha.nimbo.ts",
      "renamed",
      { search: "?token=xyz" },
      (url) => {
        visited.push(url);
      },
    );
    await nextTick();
    expect(alphaTab.find('[data-part="tab-rename-input"]').attributes("disabled")).toBeDefined();
    expect(alphaTab.find('[data-part="tab-close"]').attributes("disabled")).toBeDefined();

    await vi.waitFor(() => {
      expect(pendingReplies).toHaveLength(1);
    });
    pendingReplies.shift()?.({ result: {} });
    expect(await successCall).toBe(true);
    expect(tabs.renaming).toBeNull();
    expect(readTabOrder(sessionStorage, "/tmp/ws")).toEqual([
      "first.nimbo.ts",
      "sub/renamed.nimbo.ts",
    ]);
    expect(visited).toEqual(["/ui/sub/renamed.nimbo.ts?token=xyz"]);

    wrapper.unmount();
  });
});
