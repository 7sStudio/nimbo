// The debug window against the real js-debug, the built kernel and the system's Chrome, Chromium or Edge, run headless
// here so nothing is drawn: it takes the client realm from the tab holding it, runs that tab's client cells again and
// stops at their breakpoints, a tab that loads meanwhile stays view-only, a second debug.watch only shows it; and the
// session ends cleanly, the realm free again with nothing left behind, when debug.unwatch closes it while paused, when
// its browser goes while paused, and when a tab takes the realm over. Skipped, with the reason in its name, on a
// machine with no such browser.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RealmPages } from "@jsnb/test-tools/realm";
import {
  buildHeadlessPage,
  buildRealmPage,
  startRealmPages,
  teardownMs,
} from "@jsnb/test-tools/realm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Daemon } from "../../fixtures/daemon.js";
import { withDaemon } from "../../fixtures/daemon.js";
import type { TestNotebook } from "../../fixtures/notebook.js";
import { createNotebook } from "../../fixtures/notebook.js";
import { findBrowser } from "../../kernel/headless/executable.js";

const found = findBrowser(null).found;
const suite = found ? describe : describe.skip;
const skipped = found ? "" : " (skipped: no Chrome, Chromium or Edge on this machine)";

const terminal = new Set(["ok", "error", "interrupted"]);

/** The pids of the debug windows' browsers (not their helpers) whose profile is in `workspace`. */
function browsersOf(workspace: string): number[] {
  const profile = join(workspace, ".jsnb", "window", "profile-");
  return execFileSync("ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8" })
    .split("\n")
    .filter(
      (line) => line.includes(profile) && !line.includes("--type=") && !line.includes("crashpad"),
    )
    .map((line) => Number.parseInt(line.trim(), 10));
}

const profilesOf = (workspace: string): string[] => {
  const dir = join(workspace, ".jsnb", "window");
  return existsSync(dir) ? readdirSync(dir) : [];
};

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const end = Date.now() + 15_000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const counting = [
  "let total = 0;",
  "for (const step of [1, 2, 3]) total += step;",
  "const box = display.div();",
  "box.textContent = `total ${String(total)}`;",
];

const kindOf = async (daemon: Daemon, notebook: string) =>
  (await daemon.client.realm.status({ notebook })).kind;

/** The cell's latest execution once it ended, newer than `after`. */
async function endedAfter(daemon: Daemon, book: TestNotebook, cell: string, after: string) {
  let status = "";
  await until(async () => {
    const last = (await daemon.client.cell.get({ notebook: book.notebook, cell })).cell
      .lastExecution;
    status = last !== null && last.id !== after ? last.status : "";
    return terminal.has(status);
  }, "the run to end");
  return status;
}

/** A tab holding the notebook, its client cell run there, then the debug window opened over it, its run again paused
 * on the breakpoint on line 2. */
async function watchedBook(daemon: Daemon) {
  const book = await createNotebook(daemon);
  const { notebook } = book;
  const cell = await book.add(counting.join("\n"), "client");
  const tab = await pages.open(daemon, notebook);
  expect(tab.attached).toMatchObject({ ok: true });
  const { execution: inTab } = await daemon.client.cell.run({ notebook, cell });
  expect(inTab.status).toBe("ok");
  await daemon.client.debug.setBreakpoint({ notebook, cell, line: 2 });
  const since = daemon.events.all().at(-1)?.seq ?? 0;
  expect(await daemon.client.debug.watch({ notebook })).toEqual({ opened: true });
  expect(await tab.takenOver()).toBe(true);
  expect(await kindOf(daemon, notebook)).toBe("window");
  await daemon.events.until(
    "debug.paused",
    (e) => e.seq > since && e.data.cell === cell && e.data.line === 2,
    30_000,
  );
  return { book, cell, tab, inTab: inTab.id };
}

let uiDir: string;
let pages: RealmPages;
beforeAll(async () => {
  uiDir = await mkdtemp(join(tmpdir(), "nimbo-debug-window-page-"));
  await buildRealmPage(uiDir);
  await buildHeadlessPage(uiDir);
  pages = await startRealmPages();
});
afterAll(async () => {
  await pages.close();
  await rm(uiDir, { recursive: true, force: true });
}, teardownMs);

const options = () => ({ uiDir, debugWindowsHeadless: true });

suite(`a debug window${skipped}`, { timeout: 90_000 }, () => {
  it("takes the realm from the tab, stops its cell there, keeps it from a tab that loads, and ends on unwatch", async () => {
    await withDaemon(async (daemon) => {
      const workspace = daemon.server.workspace;
      const { book, cell, inTab } = await watchedBook(daemon);
      const { notebook } = book;
      const state = await daemon.client.debug.state({ notebook });
      expect(state).toMatchObject({ paused: { realm: "client", cell, line: 2 } });
      const read = await daemon.client.debug.evaluate({ notebook, expression: "total" });
      expect(read).toMatchObject({ realm: "client", repr: "0" });

      const second = await pages.open(daemon, notebook);
      expect(second.attached).toMatchObject({ ok: false, code: 1011 });
      expect(await daemon.client.debug.watch({ notebook })).toEqual({ opened: false });
      expect(await kindOf(daemon, notebook)).toBe("window");
      expect(browsersOf(workspace)).toHaveLength(1);

      expect(await daemon.client.debug.unwatch({ notebook })).toEqual({ closed: true });
      expect(await endedAfter(daemon, book, cell, inTab)).toBe("interrupted");
      await until(async () => (await kindOf(daemon, notebook)) === null, "the realm to be free");
      expect((await daemon.client.debug.state({ notebook })).realms.client).toBe("off");
      expect((await second.reattach()).startsWith("realm_")).toBe(true);
      expect(await kindOf(daemon, notebook)).toBe("tab");
      expect(await daemon.client.debug.unwatch({ notebook })).toEqual({ closed: false });
      await until(() => browsersOf(workspace).length === 0, "the window's browser to close");
      await until(() => profilesOf(workspace).length === 0, "its profile to go");
    }, options());
  });

  it("ends the session when its browser goes while paused, and when a tab takes the realm over", async () => {
    await withDaemon(async (daemon) => {
      const workspace = daemon.server.workspace;
      const { book, cell, tab, inTab } = await watchedBook(daemon);
      const { notebook } = book;
      for (const pid of browsersOf(workspace)) process.kill(pid, "SIGKILL");
      expect(await endedAfter(daemon, book, cell, inTab)).toBe("interrupted");
      await until(async () => (await kindOf(daemon, notebook)) === null, "the realm to be free");
      expect((await daemon.client.debug.state({ notebook })).realms.client).toBe("off");
      await until(() => profilesOf(workspace).length === 0, "the killed browser's profile to go");

      await tab.reattach();
      expect(await daemon.client.debug.watch({ notebook })).toEqual({ opened: true });
      expect(await kindOf(daemon, notebook)).toBe("window");
      await tab.takeOver();
      expect(await kindOf(daemon, notebook)).toBe("tab");
      await until(() => browsersOf(workspace).length === 0, "the window to close on a takeover");
      expect((await daemon.client.debug.state({ notebook })).realms.client).toBe("off");
    }, options());
  });
});
