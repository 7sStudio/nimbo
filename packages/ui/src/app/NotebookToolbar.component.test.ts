// NotebookToolbar's 1-click inspector button and `ui.kernel.copyInspector` command:
// hidden when no inspector URL is active, rendered with the port when active, participates in roving focus,
// and dispatches `ui.kernel.copyInspector` to copy the ws:// URL and show the confirmation toast.
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { h } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDispatcher, dispatcherKey } from "../commands/dispatch.js";
import { showNotebook } from "../fixtures/panels.js";
import { paletteCatalogue, shownEntries } from "../overlays/palette.js";
import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import { emptyMirror } from "../store/mirror.js";
import type { useNotebookStore } from "../store/notebook.js";
import { useUiStore } from "../store/ui.js";
import { host } from "./fixtures/host.js";
import { idleState } from "./fixtures/state.js";
import type { ClusterModel, TopBarModel } from "./models.js";
import NotebookToolbar from "./NotebookToolbar.vue";
import { useShell } from "./useShell.js";

const sampleUrl = "ws://127.0.0.1:9229/4c38254f-efb6-41b9-9bb9-20788d29c2c3";

const topBar: TopBarModel = {
  folder: "demo",
  home: "/",
  file: "demo.jsnb",
  save: "saved",
  staleCount: 0,
  busy: false,
  runsOff: false,
  paletteOpen: false,
  restartOpen: false,
  regions: { side: true, bottom: false, inspector: false },
};

const clusterOf = (patch: Partial<ClusterModel> = {}): ClusterModel => ({
  kernel: "idle",
  exit: null,
  pid: 42,
  inspectorUrl: null,
  menuOpen: false,
  elapsed: null,
  node: "24.0",
  page: "attached",
  ...patch,
});

function setKernel(
  inspectorUrl: string | null,
  state: "idle" | "busy" | "dead" = "idle",
): ReturnType<typeof useNotebookStore> {
  const notebook = showNotebook([]);
  notebook.mirror = {
    ...emptyMirror,
    notebook: {
      ...idleState,
      kernel: { ...idleState.kernel, state, inspectorUrl },
    },
  };
  return notebook;
}

function mountToolbar(cluster: ClusterModel) {
  const dispatcher = createDispatcher();
  const commands: (readonly [id: string, args?: Record<string, unknown>])[] = [];
  const wrapper = mount(
    {
      render: () =>
        h(
          TooltipProvider,
          {},
          {
            default: () => [
              h(NotebookToolbar, {
                model: topBar,
                cluster,
                lastRun: null,
                mac: true,
                onCommand: (id: string, args?: Record<string, unknown>) => {
                  commands.push(args === undefined ? [id] : [id, args]);
                  void dispatcher.dispatch(id, args);
                },
              }),
            ],
          },
        ),
    },
    {
      attachTo: host(),
      global: { provide: { [dispatcherKey]: dispatcher } },
    },
  );
  return { wrapper, dispatcher, commands };
}

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("NotebookToolbar inspector button", () => {
  it("hides the inspector button when inspectorUrl is null", () => {
    setKernel(null);
    const { wrapper } = mountToolbar(clusterOf({ inspectorUrl: null }));
    expect(wrapper.find('[data-testid="toolbar-inspector"]').exists()).toBe(false);
    expect(wrapper.find('[data-part="copy-inspector"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("renders with the extracted port when inspectorUrl is active, and falls back when portless", () => {
    setKernel(sampleUrl);
    const { wrapper } = mountToolbar(clusterOf({ inspectorUrl: sampleUrl }));
    const button = wrapper.find('[data-testid="toolbar-inspector"]');
    expect(button.exists()).toBe(true);
    expect(button.attributes("data-part")).toBe("copy-inspector");
    expect(button.text()).toContain("Inspect :9229");
    expect(button.attributes("aria-label")).toBe("Inspect :9229 — Copy Node inspector URL");
    wrapper.unmount();

    const portlessUrl = "ws://127.0.0.1/no-port";
    setKernel(portlessUrl);
    const portless = mountToolbar(clusterOf({ inspectorUrl: portlessUrl }));
    const fallback = portless.wrapper.get('[data-testid="toolbar-inspector"]');
    expect(fallback.text()).toContain("Inspect");
    expect(fallback.text()).not.toContain(":");
    expect(fallback.attributes("aria-label")).toBe("Inspect — Copy Node inspector URL");
    portless.wrapper.unmount();
  });

  it("dispatches ui.kernel.copyInspector on click, copies the URL, and shows the confirmation toast", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    setKernel(sampleUrl);
    const ui = useUiStore();
    const { wrapper, commands } = mountToolbar(clusterOf({ inspectorUrl: sampleUrl }));

    await wrapper.get('[data-testid="toolbar-inspector"]').trigger("click");
    await flushPromises();

    expect(commands).toEqual([["ui.kernel.copyInspector"]]);
    expect(writeText).toHaveBeenCalledWith(sampleUrl);
    expect(ui.toasts.at(-1)).toMatchObject({
      kind: "success",
      title: "Inspector URL copied — attach via chrome://inspect or VS Code",
      text: sampleUrl,
    });
    wrapper.unmount();
  });

  it("reports a clipboard error toast when writing to the clipboard fails", async () => {
    const writeText = vi.fn(() => Promise.reject(new Error("denied")));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    setKernel(sampleUrl);
    const ui = useUiStore();
    const { wrapper } = mountToolbar(clusterOf({ inspectorUrl: sampleUrl }));

    await wrapper.get('[data-testid="toolbar-inspector"]').trigger("click");
    await flushPromises();

    expect(writeText).toHaveBeenCalledWith(sampleUrl);
    expect(ui.toasts.at(-1)).toMatchObject({
      kind: "error",
      title: "Could not copy",
      text: sampleUrl,
    });
    wrapper.unmount();
  });

  it("participates in arrow-key roving focus immediately before the kernel button", async () => {
    setKernel(sampleUrl);
    const { wrapper } = mountToolbar(clusterOf({ inspectorUrl: sampleUrl }));
    const inspector = wrapper.get<HTMLButtonElement>('[data-testid="toolbar-inspector"]');
    const kernel = wrapper.get<HTMLButtonElement>('[data-testid="toolbar-kernel"]');

    kernel.element.focus();
    await kernel.trigger("keydown", { key: "ArrowLeft" });
    expect(document.activeElement).toBe(inspector.element);

    await inspector.trigger("keydown", { key: "ArrowRight" });
    expect(document.activeElement).toBe(kernel.element);
    wrapper.unmount();
  });
});

describe("ui.kernel.copyInspector command palette availability", () => {
  it("is offered only while the kernel has an active inspectorUrl", () => {
    setKernel(null);
    const dispatcher = createDispatcher();
    const catalogue = paletteCatalogue(dispatcher.commands);
    const shown = () => shownEntries(catalogue, dispatcher.find, []);

    expect(dispatcher.available("ui.kernel.copyInspector")).toBe(false);
    expect(shown().some((entry) => entry.command === "ui.kernel.copyInspector")).toBe(false);

    setKernel(sampleUrl, "idle");
    expect(dispatcher.available("ui.kernel.copyInspector")).toBe(true);
    expect(shown().find((entry) => entry.command === "ui.kernel.copyInspector")?.title).toBe(
      "Copy Node Inspector URL",
    );

    setKernel(sampleUrl, "dead");
    expect(dispatcher.available("ui.kernel.copyInspector")).toBe(false);
    expect(shown().some((entry) => entry.command === "ui.kernel.copyInspector")).toBe(false);
  });

  it("wires cluster.inspectorUrl through useShell from the kernel mirror", () => {
    const { cluster } = useShell();
    expect(cluster.value.inspectorUrl).toBeNull();

    setKernel(sampleUrl, "idle");
    expect(cluster.value.inspectorUrl).toBe(sampleUrl);

    setKernel(sampleUrl, "dead");
    expect(cluster.value.inspectorUrl).toBeNull();
  });
});
