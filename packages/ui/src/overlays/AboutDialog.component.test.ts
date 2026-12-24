// Component and store tests for the compact AboutDialog, Check for Updates command, and StatusBar/HomeStatus update notice.
import type { About, UpdateCheck } from "@jsnb/core";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import { homeMenus, notebookMenus } from "../app/appMenus.js";
import type { ClusterModel, StatusModel } from "../app/models.js";
import StatusBar from "../app/StatusBar.vue";
import { appCommands } from "../commands/app.js";
import HomeStatus from "../home/HomeStatus.vue";
import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import { useSettingsStore } from "../store/settings.js";
import { useUiStore } from "../store/ui.js";
import {
  dismissStorageKey,
  readDismissedVersion,
  useUpdatesStore,
  writeDismissedVersion,
} from "../store/updates.js";
import { useWorkspaceStore } from "../store/workspace.js";
import AboutDialog from "./AboutDialog.vue";

const sampleAbout = (overrides: Partial<About> = {}): About => ({
  product: "nimbo",
  version: "0.5.2",
  commit: "abc1234567890",
  date: "2026-12-12T00:00:00Z",
  apiVersion: 1,
  node: { daemon: "24.2.0", kernels: "24.2.0" },
  platform: "darwin-arm64",
  os: "Darwin 25.0.0",
  installMethod: "homebrew",
  ...overrides,
});

const sampleUpdate = (overrides: Partial<UpdateCheck> = {}): UpdateCheck => ({
  current: "0.5.2",
  latest: "0.6.0",
  status: "available",
  releaseUrl: "https://github.com/7sStudio/nimbo/releases/tag/v0.6.0",
  installMethod: "homebrew",
  upgradeCommand: "nimbo upgrade",
  checkedAt: "2026-12-12T01:00:00Z",
  ...overrides,
});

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
  vi.restoreAllMocks();
  uiRoot?.remove();
  uiRoot = null;
});

function mountAbout(overlay: { readonly kind: "about"; readonly checkUpdates?: boolean }) {
  return mount(
    {
      components: { TooltipProvider, AboutDialog },
      props: { overlay: { type: Object, required: true } },
      template: '<TooltipProvider><AboutDialog :overlay="overlay" /></TooltipProvider>',
    },
    { props: { overlay }, attachTo: document.body },
  );
}

describe("AboutDialog compact layout & update checks", () => {
  it("renders compact metadata pills (no <dl> table) and copies the plain-text details block", async () => {
    const workspace = useWorkspaceStore();
    vi.spyOn(workspace, "readAbout").mockResolvedValue(
      sampleAbout({ node: { daemon: "24.2.0", kernels: "22.11.0" } }),
    );
    const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const ui = useUiStore();
    const overlay = { kind: "about" } as const;
    ui.overlay = overlay;

    const wrapper = mountAbout(overlay);
    await flushPromises();
    await nextTick();

    const body = document.body.querySelector('[data-testid="about"]');
    expect(body).not.toBeNull();
    expect(body?.querySelector("dl")).toBeNull();
    expect(body?.querySelector('[data-part="about-version"]')?.textContent.trim()).toBe("v0.5.2");

    const tags = [...document.body.querySelectorAll('[data-part="about-tags"] [data-tag]')].map(
      (el) => [el.getAttribute("data-tag"), el.textContent.trim()],
    );
    expect(tags).toEqual([
      ["node", "Node 24.2.0"],
      ["kernels", "Kernels 22.11.0"],
      ["api", "API 1"],
      ["platform", "darwin-arm64"],
      ["install", "Homebrew"],
      ["commit", "abc1234"],
      ["date", "2026-12-12"],
    ]);

    const copyBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="about-copy"]');
    copyBtn?.click();
    await flushPromises();

    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0]?.[0];
    expect(copied).toContain("nimbo 0.5.2");
    expect(copied).toContain("Node: 24.2.0");
    expect(copied).toContain("Kernels' Node: 22.11.0");
    expect(copied).toContain("Install: Homebrew");

    wrapper.unmount();
  });

  it("omits Kernels pill when kernels Node matches daemon Node", async () => {
    const workspace = useWorkspaceStore();
    vi.spyOn(workspace, "readAbout").mockResolvedValue(sampleAbout());

    const ui = useUiStore();
    const overlay = { kind: "about" } as const;
    ui.overlay = overlay;

    const wrapper = mountAbout(overlay);
    await flushPromises();
    await nextTick();

    expect(document.body.querySelector('[data-tag="kernels"]')).toBeNull();
    expect(document.body.querySelector('[data-tag="node"]')?.textContent.trim()).toBe(
      "Node 24.2.0",
    );
    wrapper.unmount();
  });

  it("transitions checking -> upToDate -> available (release link + copyable upgrade) -> error", async () => {
    const workspace = useWorkspaceStore();
    vi.spyOn(workspace, "readAbout").mockResolvedValue(sampleAbout());
    const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const updates = useUpdatesStore();
    const deferred: { finish: ((value: UpdateCheck | null) => void) | null } = { finish: null };
    const checkSpy = vi.spyOn(updates, "check").mockImplementation(
      () =>
        new Promise((resolve) => {
          updates.checking = true;
          deferred.finish = (value) => {
            updates.result = value;
            updates.checking = false;
            resolve(value);
          };
        }),
    );

    const ui = useUiStore();
    const overlay = { kind: "about" } as const;
    ui.overlay = overlay;

    const wrapper = mountAbout(overlay);
    await flushPromises();
    await nextTick();

    // Idle state has Check for Updates button
    const checkBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="about-check-updates"]',
    );
    expect(checkBtn?.textContent).toContain("Check for Updates");
    checkBtn?.click();
    await nextTick();

    expect(checkSpy).toHaveBeenCalledWith(true);
    expect(document.body.querySelector('[data-part="about-updates"]')?.textContent).toContain(
      "Checking for updates…",
    );

    // Up to date
    deferred.finish?.(sampleUpdate({ status: "upToDate", latest: "0.5.2", releaseUrl: null }));
    await flushPromises();
    await nextTick();
    expect(document.body.querySelector('[data-part="about-updates"]')?.textContent).toContain(
      "You're up to date",
    );

    // Update available
    updates.result = sampleUpdate();
    await nextTick();
    const section = document.body.querySelector('[data-part="about-updates"]');
    expect(section?.textContent).toContain("v0.6.0 available");
    const link = section?.querySelector<HTMLAnchorElement>('[data-part="about-release-notes"]');
    expect(link?.getAttribute("href")).toBe(
      "https://github.com/7sStudio/nimbo/releases/tag/v0.6.0",
    );
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(section?.querySelector('[data-part="about-upgrade-command"]')?.textContent.trim()).toBe(
      "nimbo upgrade",
    );

    document.body.querySelector<HTMLButtonElement>('[data-testid="about-copy-upgrade"]')?.click();
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("nimbo upgrade");

    // Error state
    updates.result = sampleUpdate({
      status: "error",
      latest: null,
      releaseUrl: null,
      error: "Could not check for updates (offline)",
    });
    await nextTick();
    expect(document.body.querySelector('[data-part="about-updates"]')?.textContent).toContain(
      "Could not check for updates (offline)",
    );
    expect(
      document.body
        .querySelector('[data-testid="about-check-updates"]')
        ?.getAttribute("aria-label"),
    ).toBe("Retry");

    wrapper.unmount();
  });

  it("auto-runs forced update check when opened via Help > Check for Updates…", async () => {
    const workspace = useWorkspaceStore();
    vi.spyOn(workspace, "readAbout").mockResolvedValue(sampleAbout());
    const updates = useUpdatesStore();
    const checkSpy = vi
      .spyOn(updates, "check")
      .mockResolvedValue(sampleUpdate({ status: "upToDate", latest: "0.5.2", releaseUrl: null }));

    const ui = useUiStore();
    const overlay = { kind: "about", checkUpdates: true } as const;
    ui.overlay = overlay;

    const wrapper = mountAbout(overlay);
    await flushPromises();

    expect(checkSpy).toHaveBeenCalledWith(true);
    wrapper.unmount();
  });
});

describe("Help menu & ui.update.check command", () => {
  it("places Check for Updates… directly above About on both notebook and home Help menus", () => {
    for (const menus of [
      notebookMenus("system"),
      homeMenus({ lessons: [], examples: [] }, "system"),
    ]) {
      const help = menus.find((menu) => menu.label === "Help");
      expect(help).toBeDefined();
      const commands = (help?.items ?? []).flatMap((item) =>
        item.kind === "item" ? [item.command] : [],
      );
      const checkAt = commands.indexOf("ui.update.check");
      const aboutAt = commands.indexOf("ui.about.open");
      expect(checkAt).toBeGreaterThan(-1);
      expect(aboutAt).toBe(checkAt + 1);
    }
  });

  it("opens the About dialog with checkUpdates: true when running ui.update.check", () => {
    const ui = useUiStore();
    const cmd = appCommands().find((each) => each.id === "ui.update.check");
    expect(cmd).toBeDefined();
    cmd?.run();
    expect(ui.overlay).toEqual({ kind: "about", checkUpdates: true });
  });
});

describe("StatusBar & HomeStatus update notice and dismissal persistence", () => {
  it("shows a subtle update pill in StatusBar, opens About on click, and persists dismissal", async () => {
    const updates = useUpdatesStore();
    const commands: string[] = [];

    const wrapper = mount(
      {
        components: { TooltipProvider, StatusBar },
        data: () => ({ statusModel, clusterModel }),
        template:
          '<TooltipProvider><StatusBar :model="statusModel" :cluster="clusterModel" @command="onCommand" /></TooltipProvider>',
        methods: {
          onCommand(id: string) {
            commands.push(id);
          },
        },
      },
      { attachTo: document.body },
    );

    expect(wrapper.find('[data-testid="update-notice"]').exists()).toBe(false);

    updates.result = sampleUpdate();
    await nextTick();

    const notice = wrapper.find('[data-testid="update-notice"]');
    expect(notice.exists()).toBe(true);
    expect(notice.text()).toContain("Update v0.6.0");

    await notice.trigger("click");
    expect(commands).toEqual(["ui.about.open"]);

    await wrapper.find('[data-testid="update-dismiss"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-testid="update-notice"]').exists()).toBe(false);
    expect(localStorage.getItem(dismissStorageKey)).toBe("0.6.0");

    // A newer release re-surfaces the notice even though 0.6.0 was dismissed
    updates.result = sampleUpdate({ latest: "0.6.1" });
    await nextTick();
    expect(wrapper.find('[data-testid="update-notice"]').text()).toContain("Update v0.6.1");

    wrapper.unmount();
  });

  it("shows the update pill and dismiss control in HomeStatus", async () => {
    const updates = useUpdatesStore();
    updates.result = sampleUpdate();
    const commands: string[] = [];

    const wrapper = mount(
      {
        components: { TooltipProvider, HomeStatus },
        template: `<TooltipProvider>
          <HomeStatus
            root="/tmp/ws"
            :notebooks="2"
            :shown="2"
            :running="1"
            version="0.5.2"
            :pid="1234"
            :loaded="true"
            @command="onCommand"
          />
        </TooltipProvider>`,
        methods: {
          onCommand(id: string) {
            commands.push(id);
          },
        },
      },
      { attachTo: document.body },
    );

    const notice = wrapper.find('[data-testid="update-notice"]');
    expect(notice.exists()).toBe(true);
    expect(notice.text()).toContain("Update v0.6.0");

    await notice.trigger("click");
    expect(commands).toEqual(["ui.about.open"]);

    await wrapper.find('[data-testid="update-dismiss"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-testid="update-notice"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("reads and writes dismissed versions safely and skips background checks when mode is not auto", () => {
    writeDismissedVersion(localStorage, "0.6.0");
    expect(readDismissedVersion(localStorage)).toBe("0.6.0");

    const settings = useSettingsStore();
    settings.values = { "updates.mode": { value: "manual", source: "user" } };
    const updates = useUpdatesStore();
    const spy = vi.spyOn(updates, "check");
    updates.startBackgroundCheck();
    expect(spy).not.toHaveBeenCalled();
  });
});
