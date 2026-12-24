// Component and store tests for read-only Git StatusBar branch dropdown, DiffPage Git compare mode,
// branch/ref switching, empty/new-file states, and `ui.git.diff`.
import type { OpenSocket } from "@jsnb/client";
import { connectSocket } from "@jsnb/client";
import type { GitDiff, GitInfo } from "@jsnb/core";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import type { ClusterModel, StatusModel } from "../app/models.js";
import StatusBar from "../app/StatusBar.vue";
import { appCommands } from "../commands/app.js";
import { createDispatcher, dispatcherKey } from "../commands/dispatch.js";
import { cellOf, showNotebook } from "../fixtures/panels.js";
import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import { useGitStore } from "../store/git.js";
import { useSessionStore } from "../store/socket.js";
import { useUiStore } from "../store/ui.js";
import DiffPage from "./DiffPage.vue";

const statusModel: StatusModel = {
  errors: 0,
  warnings: 0,
  problemsShown: false,
  routes: 0,
  autoRun: 0,
  runsOff: false,
  mode: "command",
  cell: null,
  folded: false,
  caret: null,
  node: "24.2.0",
  bottom: false,
};

const clusterModel: ClusterModel = {
  kernel: "idle",
  node: "24.2.0",
  pid: 1234,
  exit: null,
  elapsed: null,
  page: "attached",
  menuOpen: false,
  inspectorUrl: null,
};

const sampleGitInfo = (overrides: Partial<GitInfo> = {}): GitInfo => ({
  inRepo: true,
  branch: "feat/demo",
  detached: false,
  dirty: true,
  changedCount: 2,
  notebookStatus: "modified",
  branches: ["feat/demo", "main", "release/0.5"],
  ...overrides,
});

const sampleGitDiff = (overrides: Partial<GitDiff> = {}): GitDiff => ({
  ref: "HEAD",
  label: "HEAD",
  before: "const x = 1;\n",
  after: "const x = 2;\n",
  existsInRef: true,
  ...overrides,
});

type RpcReply =
  | { readonly result: unknown }
  | {
      readonly error: { readonly code: number; readonly message: string; readonly data?: unknown };
    };

function parseRpcRequest(raw: string): {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
} {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) return {};
  return {
    id: Reflect.get(parsed, "id"),
    method: Reflect.get(parsed, "method"),
    params: Reflect.get(parsed, "params"),
  };
}

async function startRpcSession(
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

describe("StatusBar Git branch pill", () => {
  it("hides the branch pill when not inside a Git repository", () => {
    const git = useGitStore();
    git.info = sampleGitInfo({
      inRepo: false,
      branch: null,
      dirty: false,
      changedCount: 0,
      notebookStatus: null,
      branches: [],
    });

    const wrapper = mount(
      {
        components: { TooltipProvider, StatusBar },
        data: () => ({ statusModel, clusterModel }),
        template:
          '<TooltipProvider><StatusBar :model="statusModel" :cluster="clusterModel" /></TooltipProvider>',
      },
      { attachTo: document.body },
    );

    expect(wrapper.find('[data-testid="git-branch"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("shows the branch pill with dirty indicator and dropdown actions when inRepo is true", async () => {
    const notebook = showNotebook([cellOf("c_1", "const x = 2;")]);
    if (notebook.mirror.notebook !== null) {
      notebook.mirror = {
        ...notebook.mirror,
        notebook: { ...notebook.mirror.notebook, path: "demo.nimbo.ts" },
      };
    }

    const git = useGitStore();
    git.info = sampleGitInfo();
    const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const commands: { readonly id: string; readonly args?: Record<string, unknown> }[] = [];
    const wrapper = mount(
      {
        components: { TooltipProvider, StatusBar },
        data: () => ({ statusModel, clusterModel }),
        template:
          '<TooltipProvider><StatusBar :model="statusModel" :cluster="clusterModel" @command="onCommand" /></TooltipProvider>',
        methods: {
          onCommand(id: string, args?: Record<string, unknown>) {
            commands.push(args === undefined ? { id } : { id, args });
          },
        },
      },
      { attachTo: document.body },
    );

    const trigger = wrapper.get('[data-testid="git-branch"]');
    expect(trigger.text()).toContain("feat/demo");
    expect(trigger.find('[data-part="git-dirty"]').text()).toBe("· 2");

    // Open dropdown menu via keyboard (Space/Enter/ArrowDown opens Reka DropdownMenuTrigger)
    await trigger.trigger("keydown", { key: "Enter" });
    await flushPromises();
    await nextTick();

    expect(
      document.body.querySelector('[data-part="git-notebook-status"]')?.textContent.trim(),
    ).toBe("Modified");
    const compareHead = document.body.querySelector<HTMLElement>(
      '[data-testid="git-compare-head"]',
    );
    expect(compareHead?.textContent).toContain("Compare with HEAD");
    const compareMain = document.body.querySelector<HTMLElement>('[data-branch="main"]');
    expect(compareMain?.textContent).toContain("Compare with main");

    compareHead?.click();
    await nextTick();
    expect(commands).toEqual([{ id: "ui.git.diff", args: { ref: "HEAD" } }]);

    // Re-open menu and test Copy branch name
    await trigger.trigger("keydown", { key: "Enter" });
    await flushPromises();
    await nextTick();
    document.body.querySelector<HTMLElement>('[data-testid="git-copy-branch"]')?.click();
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("feat/demo");

    wrapper.unmount();
  });
});

describe("DiffPage Git compare mode & ui.git.diff", () => {
  it("opens DiffPage via ui.git.diff, switches Git ref, and handles empty & new-file states", async () => {
    const diffCalls: unknown[] = [];
    const responses: Record<string, GitDiff> = {
      HEAD: sampleGitDiff({ ref: "HEAD", before: "const x = 1;\n", after: "const x = 2;\n" }),
      main: sampleGitDiff({
        ref: "main",
        label: "main",
        before: "const x = 2;\n",
        after: "const x = 2;\n",
      }),
      "release/0.5": sampleGitDiff({
        ref: "release/0.5",
        label: "release/0.5",
        before: "",
        after: "const x = 2;\n",
        existsInRef: false,
      }),
    };

    await startRpcSession("demo.nimbo.ts", (method, params) => {
      if (method === "git.info") return { result: sampleGitInfo() };
      if (method === "git.diff") {
        diffCalls.push(params);
        const ref =
          typeof params === "object" &&
          params !== null &&
          typeof Reflect.get(params, "ref") === "string"
            ? String(Reflect.get(params, "ref"))
            : "HEAD";
        return { result: responses[ref] ?? responses.HEAD };
      }
      return { result: {} };
    });

    const notebook = showNotebook([cellOf("c_1", "const x = 2;")]);
    if (notebook.mirror.notebook !== null) {
      notebook.mirror = {
        ...notebook.mirror,
        notebook: { ...notebook.mirror.notebook, path: "demo.nimbo.ts" },
      };
    }

    const ui = useUiStore();
    const git = useGitStore();
    await git.refresh("demo.nimbo.ts");
    expect(git.info?.branch).toBe("feat/demo");

    // Run ui.git.diff command from Command Palette
    const cmd = appCommands().find((each) => each.id === "ui.git.diff");
    expect(cmd).toBeDefined();
    cmd?.run();
    expect(ui.page).toBe("diff");
    expect(ui.diff).toEqual({ path: "demo.nimbo.ts", kind: "git", ref: "HEAD" });

    const wrapper = mount(
      {
        components: { TooltipProvider, DiffPage },
        template: "<TooltipProvider><DiffPage /></TooltipProvider>",
      },
      {
        attachTo: document.body,
        global: { provide: { [dispatcherKey]: createDispatcher() } },
      },
    );
    await flushPromises();
    await nextTick();

    expect(wrapper.get('[data-testid="diff-title"]').text()).toBe("demo.nimbo.ts (HEAD ↔ Working)");
    expect(diffCalls).toEqual([{ notebook: "demo.nimbo.ts", ref: "HEAD" }]);
    expect(wrapper.find('[data-testid="diff-empty"]').exists()).toBe(false);

    // Switch ref selector to `main` (identical -> shows calm empty state)
    const select = wrapper.get<HTMLSelectElement>('[data-testid="diff-git-ref"]');
    expect(select.findAll("option").map((o) => o.element.value)).toEqual([
      "HEAD",
      "feat/demo",
      "main",
      "release/0.5",
    ]);
    await select.setValue("main");
    await flushPromises();
    await nextTick();

    expect(ui.diff).toEqual({ path: "demo.nimbo.ts", kind: "git", ref: "main" });
    expect(wrapper.get('[data-testid="diff-title"]').text()).toBe("demo.nimbo.ts (main ↔ Working)");
    expect(wrapper.get('[data-testid="diff-empty"]').text()).toContain(
      "No changes compared to main.",
    );

    // Switch ref selector to `release/0.5` (not in ref -> shows new-file pill)
    await select.setValue("release/0.5");
    await flushPromises();
    await nextTick();

    expect(wrapper.get('[data-testid="diff-new-file"]').text()).toContain(
      "New in working tree (not in release/0.5)",
    );

    wrapper.unmount();
  });
});

describe("DiffPage on a version of local history", () => {
  it("shows a rename without Metadata Changes, code too large to keep, and opens a cell still there", async () => {
    const side = (id: string, index: number, more = {}) => ({
      id,
      index,
      type: "server" as const,
      source: "x",
      meta: {},
      ...more,
    });
    await startRpcSession("demo.nimbo.ts", () => ({
      result: {
        against: "previous",
        version: {
          id: 2,
          at: "2026-01-02T10:00:00.000Z",
          kind: "edit",
          by: "user",
          previous: 1,
          changes: [],
          moved: false,
          latest: true,
        },
        notebook: {
          header: [],
          rows: [
            {
              status: "modified",
              before: side("c_1", 0, { meta: { title: "old" } }),
              after: side("c_1", 0, { meta: { title: "new" } }),
              changes: { meta: [{ key: "title", from: "old", to: "new" }] },
            },
            {
              status: "modified",
              before: side("c_gone", 1, { source: "", large: true }),
              after: side("c_gone", 1, { source: "", large: true }),
              changes: {},
            },
          ],
          stats: { added: 0, removed: 0, modified: 2, moved: 0, unchanged: 0 },
        },
      },
    }));
    const notebook = showNotebook([cellOf("c_1", "x")]);
    if (notebook.mirror.notebook !== null)
      notebook.mirror = {
        ...notebook.mirror,
        notebook: { ...notebook.mirror.notebook, path: "demo.nimbo.ts" },
      };
    const ui = useUiStore();
    ui.diff = { path: "demo.nimbo.ts", kind: "history", version: 2 };
    ui.page = "diff";
    const wrapper = mount(
      {
        components: { TooltipProvider, DiffPage },
        template: "<TooltipProvider><DiffPage /></TooltipProvider>",
      },
      { global: { provide: { [dispatcherKey]: createDispatcher() } } },
    );
    await flushPromises();
    const cells = wrapper.findAll("article");
    expect(cells.map((cell) => cell.get('[data-part="badge"]').text())).toEqual([
      "Modified",
      "Modified",
    ]);
    expect(cells[0]?.get("dl").text()).toContain('"old" → "new"');
    expect(cells[1]?.get('[data-part="large"]').text()).toContain("not kept");
    expect(cells[1]?.get("button").attributes("disabled")).toBeDefined();
    await cells[0]?.get("button").trigger("click");
    await flushPromises();
    expect(ui.page).not.toBe("diff");
    expect(ui.selected).toBe("c_1");
    wrapper.unmount();
  });
});
