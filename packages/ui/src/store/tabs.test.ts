// Unit and component tests for multi-notebook tabs, Quick Switcher fuzzy matching, keyboard bindings, and UI flows.
import type { NotebookEntry } from "@jsnb/core";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";

import NotebookTabs from "../app/NotebookTabs.vue";
import { createDispatcher, dispatcherKey } from "../commands/dispatch.js";
import { cellOf, showNotebook } from "../fixtures/panels.js";
import { keysFor } from "../keyboard/keymap.js";
import { createShortcuts } from "../keyboard/useShortcuts.js";
import QuickSwitcher from "../overlays/QuickSwitcher.vue";
import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import { useUiStore } from "./ui.js";
import { useWorkspaceStore } from "./workspace.js";
import {
  adjacentTab,
  buildTabs,
  fuzzyScore,
  normalizeNewNotebookName,
  preserveOrder,
  readTabOrder,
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
  uiRoot?.remove();
  uiRoot = null;
});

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

  it("normalizes new notebook names and rejects invalid segments", () => {
    expect(normalizeNewNotebookName("scratch")).toBe("scratch.nimbo.ts");
    expect(normalizeNewNotebookName("  reports/q4  ")).toBe("reports/q4.nimbo.ts");
    expect(normalizeNewNotebookName("demo.nimbo.ts")).toBe("demo.nimbo.ts");
    expect(normalizeNewNotebookName("old.jsnb")).toBe("old.jsnb");
    expect(normalizeNewNotebookName("   ")).toBeNull();
    expect(normalizeNewNotebookName("../escape")).toBeNull();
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

describe("NotebookTabs and QuickSwitcher components", () => {
  it("renders open notebook tabs, active state, dirty indicator, inline new input and switcher button", async () => {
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
    expect(tabs[1]?.find('[data-part="tab-dirty"]').exists()).toBe(true);
    expect(tabs[0]?.find('[data-part="tab-dirty"]').exists()).toBe(false);

    await tabsWrapper.find('[data-part="tab-new"]').trigger("click");
    await nextTick();
    expect(tabsWrapper.find('[data-part="tab-new-input"]').exists()).toBe(true);
    await tabsWrapper.find('[data-part="tab-new-input"]').trigger("keydown", { key: "Escape" });
    await nextTick();
    expect(tabsWrapper.find('[data-part="tab-new-input"]').exists()).toBe(false);

    await tabsWrapper.find('[data-part="tab-switcher"]').trigger("click");
    expect(commands).toEqual(["ui.switcher.open"]);
    tabsWrapper.unmount();
  });

  it("filters notebooks, headings/cells, and offers create notebook in QuickSwitcher", async () => {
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

    // Filter to a heading and select via Enter
    if (input !== null) {
      input.value = "Quarterly";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await nextTick();
    expect(document.body.querySelector('[data-part="switcher-create"]')?.textContent).toContain(
      "Create Quarterly.nimbo.ts",
    );

    const cellRows = [
      ...document.body.querySelectorAll<HTMLElement>(
        '[data-part="switcher-cells"] [data-part="switcher-option"]',
      ),
    ];
    expect(cellRows).toHaveLength(1);
    expect(cellRows[0]?.dataset.cellTarget).toBe("c_md");

    input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await nextTick();
    expect(ui.selected).toBe("c_md");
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
