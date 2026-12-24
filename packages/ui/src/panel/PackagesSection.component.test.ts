// PackagesSection's debounced npm search, immediate Enter search, out-of-order response protection,
// animated 3-dot loading indicator + trailing spinner, and exact-match / add / remove actions.
import { flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mountPanel, showNotebook } from "../fixtures/panels.js";
import type { SearchAnswer } from "../store/workspace.js";
import { useWorkspaceStore } from "../store/workspace.js";
import PackagesSection from "./PackagesSection.vue";

const answerOf = (
  names: readonly string[],
  options: { readonly exactOnly?: true; readonly registry?: string } = {},
): SearchAnswer => ({
  registry: options.registry ?? "https://registry.npmjs.org",
  total: names.length,
  results: names.map((name) => ({
    name,
    version: "1.0.0",
    description: `${name} package`,
    keywords: [],
    links: {},
    weeklyDownloads: 4200,
  })),
  ...(options.exactOnly === true ? { exactOnly: true } : {}),
});

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mountPackages(answer: unknown = {}) {
  showNotebook([], [], true);
  const workspace = useWorkspaceStore();
  workspace.packages = [{ name: "nanoid", version: "5.0.0" }];
  const mounted = mountPanel(PackagesSection, { answer });
  return { ...mounted, workspace };
}

describe("PackagesSection debounced search", () => {
  it("debounces rapid typing into a single packages.search call after 300ms", async () => {
    const { wrapper, workspace } = mountPackages();
    const search = vi.spyOn(workspace, "search").mockResolvedValue(answerOf(["zod"]));
    const input = wrapper.get("#package-names");

    await input.setValue("z");
    await vi.advanceTimersByTimeAsync(100);
    await input.setValue("zo");
    await vi.advanceTimersByTimeAsync(150);
    await input.setValue("zod");
    await vi.advanceTimersByTimeAsync(299);

    expect(search).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await flushPromises();

    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]?.[0]).toBe("zod");
    expect(wrapper.find('[data-result="zod"]').exists()).toBe(true);
  });

  it("searches immediately when pressing Enter and cancels the pending debounce", async () => {
    const { wrapper, workspace } = mountPackages();
    const search = vi.spyOn(workspace, "search").mockResolvedValue(answerOf(["stripe"]));
    const input = wrapper.get("#package-names");

    await input.setValue("stripe");
    expect(search).not.toHaveBeenCalled();

    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]?.[0]).toBe("stripe");
    expect(wrapper.find('[data-result="stripe"]').exists()).toBe(true);

    await vi.advanceTimersByTimeAsync(500);
    await flushPromises();
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("ignores stale out-of-order responses", async () => {
    const { wrapper, workspace } = mountPackages();
    const first = deferred<SearchAnswer | string | undefined>();
    const second = deferred<SearchAnswer | string | undefined>();
    const search = vi
      .spyOn(workspace, "search")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const input = wrapper.get("#package-names");

    await input.setValue("re");
    await vi.advanceTimersByTimeAsync(300);
    expect(search).toHaveBeenCalledTimes(1);

    await input.setValue("react");
    await vi.advanceTimersByTimeAsync(300);
    expect(search).toHaveBeenCalledTimes(2);

    // Newer request resolves first
    second.resolve(answerOf(["react", "react-dom"]));
    await flushPromises();
    expect(wrapper.find('[data-result="react"]').exists()).toBe(true);
    expect(wrapper.find('[data-part="packages-searching"]').exists()).toBe(false);

    // Older request resolves late (even ignoring abort signal) — must be ignored
    first.resolve(answerOf(["redis"]));
    await flushPromises();
    expect(wrapper.find('[data-result="react"]').exists()).toBe(true);
    expect(wrapper.find('[data-result="redis"]').exists()).toBe(false);
  });

  it("shows trailing spinner and animated 3-dot Searching status while searching, then clears when results arrive", async () => {
    const { wrapper, workspace } = mountPackages();
    const pending = deferred<SearchAnswer | string | undefined>();
    vi.spyOn(workspace, "search").mockReturnValueOnce(pending.promise);
    const input = wrapper.get("#package-names");

    await input.setValue("lodash");

    // Visible while debouncing
    expect(wrapper.find('[data-part="search-spinner"]').exists()).toBe(true);
    expect(wrapper.find('[data-part="search-clear"]').exists()).toBe(false);
    const status = wrapper.get('[data-part="packages-searching"]');
    expect(status.attributes("role")).toBe("status");
    expect(status.text()).toContain("Searching");
    expect(status.findAll('[data-part="search-dot"]')).toHaveLength(3);

    // Still visible while in flight
    await vi.advanceTimersByTimeAsync(300);
    expect(wrapper.find('[data-part="search-spinner"]').exists()).toBe(true);
    expect(wrapper.find('[data-part="packages-searching"]').exists()).toBe(true);

    // Clears once results arrive, showing clear button instead of spinner
    pending.resolve(answerOf(["lodash"]));
    await flushPromises();
    expect(wrapper.find('[data-part="search-spinner"]').exists()).toBe(false);
    expect(wrapper.find('[data-part="packages-searching"]').exists()).toBe(false);
    expect(wrapper.find('[data-part="search-clear"]').exists()).toBe(true);
    expect(wrapper.find('[data-result="lodash"]').exists()).toBe(true);
  });

  it("cancels pending and in-flight searches when cleared", async () => {
    const { wrapper, workspace } = mountPackages();
    const pending = deferred<SearchAnswer | string | undefined>();
    vi.spyOn(workspace, "search").mockReturnValueOnce(pending.promise);
    const input = wrapper.get("#package-names");

    await input.setValue("axios");
    await vi.advanceTimersByTimeAsync(300);
    expect(wrapper.find('[data-part="packages-searching"]').exists()).toBe(true);

    await input.setValue("");
    expect(wrapper.find('[data-part="packages-searching"]').exists()).toBe(false);
    expect(wrapper.find('[data-part="search-spinner"]').exists()).toBe(false);

    pending.resolve(answerOf(["axios"]));
    await flushPromises();
    expect(wrapper.find('[data-testid="search-results"]').exists()).toBe(false);
  });
});

describe("PackagesSection fallbacks and actions", () => {
  it("preserves unsupported-registry fallback, Add, and Remove actions", async () => {
    const { wrapper, workspace, calls } = mountPackages();
    vi.spyOn(workspace, "search").mockResolvedValueOnce(
      answerOf(["internal-pkg"], {
        exactOnly: true,
        registry: "https://artifactory.example.com/npm/",
      }),
    );
    const input = wrapper.get("#package-names");

    await input.setValue("internal-pkg");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(wrapper.get('[data-testid="search-unsupported"]').text()).toContain(
      "artifactory.example.com",
    );
    expect(wrapper.find('[data-testid="search-fallback"]').exists()).toBe(true);

    await wrapper.get('button[aria-label="Install internal-pkg"]').trigger("click");
    await flushPromises();
    expect(calls).toContainEqual(["ui.packages.install", { names: ["internal-pkg"] }]);

    await wrapper.get('button[aria-label="Remove nanoid"]').trigger("click");
    expect(calls).toContainEqual(["ui.packages.remove", { names: ["nanoid"] }]);
  });
});
