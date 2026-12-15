// Tests async display.mermaid() & display.react() snapshot awaiting, React stale-mount guard,
// reactive control styling + guarded onChange callbacks, and imports.ts HEAD caching.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createWorld } from "../fixtures/world.js";
import type { World } from "../fixtures/world.js";
import { loadModule } from "../realm/imports.js";
import { mountReactElement } from "./reactMount.js";

let world: World;
beforeEach(async () => {
  world = await createWorld();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await world.dispose();
});

describe("display.mermaid() async snapshot", () => {
  it("awaits Pele SVG rendering before reporting the cell DOM snapshot", async () => {
    const result = await world.run('display.mermaid("graph TD; A[Start] --> B[End];")');
    expect(result.status.status).toBe("ok");
    const dom = result.outputs.find((o) => o.kind === "dom");
    expect(dom?.kind).toBe("dom");
    if (dom?.kind !== "dom") return;
    expect(dom.html).toContain("<svg");
    expect(dom.text).toContain("Start");
    expect(dom.text).toContain("End");
  });
});

describe("display.react() async snapshot and stale guard", () => {
  it("awaits async React commit before reporting DOM snapshot", async () => {
    const reactModuleSource = `
      export function createRoot(container) {
        return {
          render(element) {
            setTimeout(() => {
              const span = document.createElement("span");
              span.textContent = element?.props?.label ?? "mounted";
              container.replaceChildren(span);
            }, 0);
          },
          unmount() {
            container.replaceChildren();
          },
        };
      }
    `;
    const reactModuleUrl = `data:text/javascript,${encodeURIComponent(reactModuleSource)}`;
    const reactWorld = await createWorld({
      importUrl: (specifier) => (specifier === "react-dom/client" ? reactModuleUrl : specifier),
    });

    try {
      const first = await reactWorld.run(
        '({ $$typeof: Symbol.for("react.element"), type: "div", props: { label: "Hello React" } })',
      );
      expect(first.status.status).toBe("ok");
      const dom = first.outputs.find((o) => o.kind === "dom");
      expect(dom?.kind).toBe("dom");
      if (dom?.kind === "dom") {
        expect(dom.html).toContain("Hello React");
      }
    } finally {
      await reactWorld.dispose();
    }
  });

  it("aborts React mount if run becomes stale while importing react-dom/client", async () => {
    let stale = false;
    let createRootCalled = false;
    let releaseImport: (() => void) | undefined;
    const target = document.createElement("div");
    const disposers: (() => void)[] = [];

    const mounting = mountReactElement(
      { $$typeof: Symbol.for("react.element"), type: "div", props: {} },
      target,
      async () => {
        await new Promise<void>((resolve) => {
          releaseImport = resolve;
        });
        return {
          createRoot: () => {
            createRootCalled = true;
            return { render: () => undefined, unmount: () => undefined };
          },
        };
      },
      (cleanup) => {
        disposers.push(cleanup);
      },
      () => stale,
    );

    stale = true;
    releaseImport?.();
    await mounting;
    expect(createRootCalled).toBe(false);
    expect(disposers).toHaveLength(0);
  });
});

describe("reactive controls", () => {
  it("uses --nimbo-code on inputs/selects, styles options, and keeps reactive propagation alive when onChange throws", async () => {
    const reactiveCalls: { readonly cell: string; readonly immediate: boolean }[] = [];
    const controlWorld = await createWorld({
      onControlChange: (cell, immediate) => {
        reactiveCalls.push({ cell, immediate });
      },
    });
    try {
      const run = await controlWorld.run(`
        const sel = display.select({
          label: "Mode",
          options: ["alpha", "beta"],
          onChange: () => { throw new Error("listener boom"); }
        });
      `);
      expect(run.status.status).toBe("ok");
      const container = controlWorld.realm.containerOf(run.cell);
      const select = container?.querySelector("select");
      const option = container?.querySelector("option");
      expect(select?.getAttribute("style")).toContain("--nimbo-code");
      expect(select?.getAttribute("style")).not.toContain("--nimbo-sheet");
      expect(option?.getAttribute("style")).toContain("--nimbo-code");

      if (select) {
        select.value = "beta";
        select.dispatchEvent(new Event("change"));
      }
      expect(reactiveCalls).toEqual([{ cell: run.cell, immediate: true }]);
      const errorOut = await controlWorld.transport.until(
        (r) =>
          r.execution === run.execution &&
          r.output?.kind === "error" &&
          r.output.error.message === "listener boom",
      );
      expect(errorOut.output?.kind).toBe("error");
    } finally {
      await controlWorld.dispose();
    }
  });
});

describe("loadModule versionedUrl HEAD cache", () => {
  it("caches HEAD requests briefly for repeated workspace module imports", async () => {
    let headCount = 0;
    const origFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === "HEAD" && url.includes("/npm/.%2Fcached-helper.ts")) {
        headCount += 1;
        return new Response(null, { status: 200, headers: { "x-nimbo-version": "v1" } });
      }
      if (url.includes("/npm/.%2Fcached-helper.ts")) {
        return new Response(JSON.stringify({ error: { message: "not served" } }), { status: 404 });
      }
      return origFetch(input, init);
    });

    await loadModule("/npm/.%2Fcached-helper.ts").catch(() => undefined);
    await loadModule("/npm/.%2Fcached-helper.ts").catch(() => undefined);
    await loadModule("/npm/.%2Fcached-helper.ts").catch(() => undefined);
    expect(headCount).toBe(1);
  });
});
