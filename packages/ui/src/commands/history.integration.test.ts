// @vitest-environment node
// Restores from the page on a real daemon: the undo a toast offers takes back what the restore did and no more, older
// versions are listed once however often they are asked for, and what did not come back whole is said.
import { writeFile } from "node:fs/promises";

import { withDaemon } from "@jsnb/test-daemon";
import { expect, it } from "vitest";

import { useHistoryStore } from "../store/history.js";
import { startPage, whenTrue } from "../store/fixtures/page.js";
import { createDispatcher } from "./dispatch.js";

const notebook = "history.nimbo.ts";

it("the undo of a cell's restore leaves what changed since in the other cells", () =>
  withDaemon(async (daemon) => {
    const { store, ui } = await startPage(daemon, notebook);
    const dispatcher = createDispatcher();
    const a = (await store.add("server", undefined, "a"))?.id ?? "";
    const b = (await store.add("server", undefined, "b"))?.id ?? "";
    const [first] = (await daemon.client.history.list({ notebook })).versions;
    await store.update(a, { source: "a2" });
    await dispatcher.dispatch("ui.history.restore", { version: first?.id, cells: [a] });
    await whenTrue(() => store.byId.get(a)?.source === "a");
    const undo = ui.toasts.at(-1)?.action;
    const agent = daemon.http({ client: "cli", agent: "codex" });
    await agent.cell.update({ notebook, cell: b, source: "b, edited since" });
    const { cell: c } = await agent.cell.add({ notebook, type: "server", source: "new since" });
    await dispatcher.dispatch(undo?.command ?? "", undo?.args);
    await whenTrue(() => store.byId.get(a)?.source === "a2");
    expect(store.byId.get(b)?.source).toBe("b, edited since");
    expect(store.byId.get(c.id)?.source).toBe("new since");
    expect(ui.toasts.at(-1)?.title).toBe("Restore undone");
  }));

it("a restore with history off says what it did, and its undo has the unsaved work", () =>
  withDaemon(async (daemon) => {
    const { store, ui } = await startPage(daemon, notebook);
    const dispatcher = createDispatcher();
    const a = (await store.add("server", undefined, "old"))?.id ?? "";
    const [first] = (await daemon.client.history.list({ notebook })).versions;
    await daemon.client.settings.set({ key: "history.enabled", value: false, scope: "user" });
    await store.update(a, { source: "an hour of work" });
    await dispatcher.dispatch("ui.history.restore", { version: first?.id });
    await whenTrue(() => store.byId.get(a)?.source === "old");
    expect(ui.toasts.at(-1)?.title).toBe("Notebook restored");
    const undo = ui.toasts.at(-1)?.action;
    await dispatcher.dispatch(undo?.command ?? "", undo?.args);
    await whenTrue(() => store.byId.get(a)?.source === "an hour of work");
  }));

it("Show Older clicked twice lists each version once", () =>
  withDaemon(async (daemon) => {
    const { store } = await startPage(daemon, notebook);
    const history = useHistoryStore();
    const a = (await store.add("server", undefined, "0"))?.id ?? "";
    for (let n = 1; n <= 55; n += 1) {
      await daemon.client.cell.update({ notebook, cell: a, source: String(n) });
      await daemon.client.history.list({ notebook, limit: 1 }); // ends the version
    }
    const stop = history.follow();
    await whenTrue(() => history.versions.length === 50);
    await Promise.all([history.older(), history.older()]);
    // a change reads the newest page again, and keeps the older ones shown under it
    await daemon.client.cell.update({ notebook, cell: a, source: "one more" });
    await whenTrue(() => history.versions.length === 56);
    stop();
    const ids = history.versions.map((version) => version.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(56);
    expect(history.more).toBe(false);
  }));

it("a cell back with *** for a secret is said so", () =>
  withDaemon(
    async (daemon, ws) => {
      const { store, ui } = await startPage(daemon, notebook);
      const dispatcher = createDispatcher();
      const a = (await store.add("server", undefined, 'call("tok-1234567890")'))?.id ?? "";
      const [first] = (await daemon.client.history.list({ notebook })).versions;
      await daemon.client.cell.delete({ notebook, cell: a });
      await writeFile(ws.path(".env"), "TOKEN=tok-another-value\n");
      await new Promise((done) => setTimeout(done, 300));
      await dispatcher.dispatch("ui.history.restore", { version: first?.id, cells: [a] });
      await whenTrue(() => store.byId.get(a)?.source === 'call("***")');
      expect(ui.toasts.at(-1)).toMatchObject({
        title: "Cell restored",
        text: "1 cell with *** for a secret or data not kept",
      });
    },
    { files: { env: { TOKEN: "tok-1234567890" } } },
  ));
