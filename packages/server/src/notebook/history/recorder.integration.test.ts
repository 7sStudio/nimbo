// When changes become versions, whose they are, and what is never lost between two of them.
import { mkdir, writeFile } from "node:fs/promises";

import { withWorkspace } from "@jsnb/test-tools/workspace";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openPlace } from "../../files/history/place.js";
import type { HistoryCell, HistoryStore } from "../../files/history/store.js";
import { createStore } from "../../files/history/store.js";
import type { Recorder } from "./recorder.js";
import { createRecorder, defaultTiming } from "./recorder.js";

type World = {
  readonly store: HistoryStore;
  readonly recorder: Recorder;
  /** Sets the cells `[id, source]` and tells the recorder who did. */
  readonly edit: (who: "you" | "claude" | "codex" | "file", ...cells: [string, string][]) => void;
  readonly versions: () => string[];
  readonly wrote: (number | null)[];
  readonly failures: unknown[];
  enabled: boolean;
};

const editors = {
  you: { client: "ui" },
  claude: { client: "mcp", agent: "claude" },
  codex: { client: "mcp", agent: "codex" },
  file: { client: "file" },
} as const;

async function world(run: (world: World) => void): Promise<void> {
  await withWorkspace(async (ws) => {
    await mkdir(ws.path("project/.nimbo"), { recursive: true });
    await writeFile(ws.path("project/a.nimbo.ts"), "");
    const root = ws.path("project");
    const db = await openPlace(ws.path("history"), {
      root,
      jsnbDir: ws.path("project/.nimbo"),
      warn: () => undefined,
    });
    const store = createStore(db, {
      root,
      secrets: { redact: (text) => text, values: () => ({}) },
    });
    const notebook = store.add("a.nimbo.ts");
    let cells: readonly HistoryCell[] = [];
    const wrote: (number | null)[] = [];
    const failures: unknown[] = [];
    const recorder = createRecorder(
      {
        store,
        notebook: () => notebook,
        cells: () => cells,
        now: () => new Date(),
        timing: defaultTiming,
        enabled: () => made.enabled,
        wrote: (latest) => wrote.push(latest),
        failed: (error) => failures.push(error),
      },
      null,
    );
    const made: World = {
      store,
      recorder,
      enabled: true,
      failures,
      wrote,
      edit: (who, ...next) => {
        cells = next.map(([id, source]) => ({
          id,
          type: "server",
          source,
          title: undefined,
          manual: false,
        }));
        recorder.touch(editors[who]);
      },
      versions: () =>
        [...store.list(notebook, { limit: 100 })].reverse().map((version) => {
          const code = store.cells(version.id).map((cell) => cell.source);
          return `${version.author.run ?? version.author.agent ?? version.author.by}: ${code.join("|")}`;
        }),
    };
    vi.useFakeTimers({ now: new Date("2026-01-01T10:00:00Z") });
    try {
      run(made);
    } finally {
      recorder.end();
      vi.useRealTimers();
      store.close();
    }
  });
}

beforeEach(() => vi.useRealTimers());
afterEach(() => vi.useRealTimers());
const wait = (ms: number): void => {
  vi.advanceTimersByTime(ms);
};

describe("one version or several", () => {
  it("one burst of typing is one version, written a second after each pause", () =>
    world(({ edit, versions, wrote }) => {
      edit("you", ["c_000001", "a"]);
      wait(500);
      expect(versions()).toEqual([]);
      wait(600);
      expect(versions()).toEqual(["user: a"]);
      wait(20_000);
      edit("you", ["c_000001", "ab"]);
      wait(1100);
      expect(versions()).toEqual(["user: ab"]);
      expect(wrote).toHaveLength(2);
    }));

  it("a pause of half a minute ends it, and so do five minutes of typing", () =>
    world(({ edit, versions }) => {
      edit("you", ["c_000001", "a"]);
      wait(31_000);
      edit("you", ["c_000001", "ab"]);
      wait(1100);
      expect(versions()).toEqual(["user: a", "user: ab"]);
      for (let n = 0; n < 62; n += 1) {
        wait(5000);
        edit("you", ["c_000001", `long ${String(n)}`]);
      }
      wait(1100);
      expect(versions()).toHaveLength(3);
    }));

  it("someone who never pauses is still written every ten seconds", () =>
    world(({ edit, versions }) => {
      for (let n = 0; n < 25; n += 1) {
        edit("you", ["c_000001", String(n)]);
        wait(500);
      }
      expect(versions()).toEqual(["user: 20"]);
    }));

  it("another author ends the version of the one before, with only what that one did", () =>
    world(({ edit, versions, recorder }) => {
      edit("you", ["c_000001", "mine"]);
      edit("claude", ["c_000001", "mine"], ["c_000002", "claude"]);
      edit("codex", ["c_000001", "mine"], ["c_000002", "codex"]);
      edit("file", ["c_000002", "codex"], ["c_000001", "mine"]);
      recorder.end();
      expect(versions()).toEqual([
        "user: mine",
        "claude: mine|claude",
        "codex: mine|codex",
        "external: codex|mine",
      ]);
    }));

  it("typed and taken back is no version", () =>
    world(({ edit, versions, store }) => {
      edit("you", ["c_000001", "a"]);
      wait(40_000);
      edit("you", ["c_000001", "abc"]);
      wait(2000);
      edit("you", ["c_000001", "a"]);
      wait(2000);
      expect(versions()).toEqual(["user: a"]);
      expect(store.changes(1)).toHaveLength(1);
    }));
});

describe("what is about to be lost", () => {
  it("a cell typed and deleted at once is still found", () =>
    world(({ edit, versions, recorder }) => {
      edit("you", ["c_000001", "keep"], ["c_000002", "typed a moment ago"]);
      wait(300);
      edit("you", ["c_000001", "keep"]);
      recorder.end();
      expect(versions()).toEqual(["user: keep|typed a moment ago", "user: keep"]);
    }));

  it("and so is a cell emptied, but deleting old cells one by one is one version", () =>
    world(({ edit, versions, recorder }) => {
      edit("you", ["c_000001", "a"], ["c_000002", "b"], ["c_000003", "c"]);
      wait(60_000);
      edit("you", ["c_000002", "b"], ["c_000003", "c"]);
      edit("you", ["c_000003", "c"]);
      wait(60_000);
      edit("you", ["c_000003", "c, then more"]);
      edit("you", ["c_000003", " "]);
      recorder.end();
      expect(versions()).toEqual(["user: a|b|c", "user: c", "user: c, then more", "user:  "]);
    }));
});

describe("a chat turn", () => {
  it("is the agent's in one version, what the user writes meanwhile apart, and starts from a known one", () =>
    world(({ edit, versions, recorder, store }) => {
      edit("you", ["c_000001", "mine"]);
      const before = recorder.mark();
      expect(store.cells(before ?? 0).map((cell) => cell.source)).toEqual(["mine"]);
      const over = recorder.turn({
        run: "ag_1",
        prompt: "add b",
        agent: "claude",
        writesFiles: true,
      });
      edit("claude", ["c_000001", "mine"], ["c_000002", "b"]);
      edit("file", ["c_000001", "mine"], ["c_000002", "b2"]);
      edit("you", ["c_000001", "mine too"], ["c_000002", "b2"]);
      edit("claude", ["c_000001", "mine too"], ["c_000002", "b3"]);
      over();
      edit("claude", ["c_000001", "mine too"], ["c_000002", "outside the chat"]);
      recorder.end();
      expect(versions()).toEqual([
        "user: mine",
        "ag_1: mine|b2",
        "user: mine too|b2",
        "ag_1: mine too|b3",
        "claude: mine too|outside the chat",
      ]);
    }));

  it("stopped by a reset, it may settle late and takes nothing from the next one", () =>
    world(({ edit, versions, recorder }) => {
      const turn = { prompt: "x", agent: "claude", writesFiles: false };
      const stale = recorder.turn({ ...turn, run: "ag_1" });
      edit("claude", ["c_000001", "a"]);
      const over = recorder.turn({ ...turn, run: "ag_2" });
      stale();
      edit("claude", ["c_000001", "b"]);
      over();
      over();
      expect(versions()).toEqual(["ag_1: a", "ag_2: b"]);
    }));

  it("can go back to an empty notebook", () =>
    world(({ recorder, store }) => {
      const before = recorder.mark();
      expect(before).not.toBeNull();
      expect(store.cells(before ?? 0)).toEqual([]);
      expect(recorder.mark()).toBe(before);
    }));
});

it("turned off in the middle of a version, what came after is not taken for kept", () =>
  world((made) => {
    const { edit, recorder, store } = made;
    edit("you", ["c_000001", "kept"]);
    wait(1100);
    made.enabled = false;
    edit("you", ["c_000001", "not kept"]);
    wait(1100);
    made.enabled = true;
    const before = recorder.mark();
    expect(store.cells(before ?? 0).map((cell) => cell.source)).toEqual(["not kept"]);
    expect(store.changes(before ?? 0)).toMatchObject([{ change: "edited" }]);
  }));

it("a write that failed is made up for by the next", () =>
  world((made) => {
    const { edit, recorder, store, versions } = made;
    edit("you", ["c_000001", "a"]);
    wait(1100);
    const { write } = store;
    Object.assign(store, {
      write: () => {
        throw new Error("the disk is full");
      },
    });
    edit("you", ["c_000001", "a"], ["c_000002", "b"]);
    wait(1100);
    recorder.end();
    Object.assign(store, { write });
    expect(made.failures).toHaveLength(1);
    const before = recorder.mark();
    expect(store.cells(before ?? 0)).toHaveLength(2);
    expect(versions()).toEqual(["user: a", "user: a|b"]);
  }));

it("a restore keeps what it replaces even when turned off, and does nothing when it cannot", () =>
  world((made) => {
    const { edit, recorder, store, versions } = made;
    edit("you", ["c_000001", "old"]);
    recorder.end();
    made.enabled = false;
    edit("you", ["c_000001", "work"]);
    const before = recorder.restoring(1, () => {
      edit("you", ["c_000001", "old"]);
    });
    expect(store.cells(before ?? 0).map((cell) => cell.source)).toEqual(["work"]);
    expect(versions()).toEqual(["user: old", "user: work", "user: old"]);
    edit("you", ["c_000001", "more work"]);
    Object.assign(store, {
      write: () => {
        throw new Error("the disk is full");
      },
    });
    let ran = false;
    expect(recorder.restoring(1, () => (ran = true))).toBeNull();
    expect(ran).toBe(false);
  }));

it("turned off keeps nothing, and turned on again keeps all there is", () =>
  world((made) => {
    const { edit, versions, recorder } = made;
    made.enabled = false;
    edit("you", ["c_000001", "secret work"]);
    wait(2000);
    expect(recorder.mark()).toBeNull();
    expect(versions()).toEqual([]);
    made.enabled = true;
    edit("you", ["c_000001", "secret work"], ["c_000002", "b"]);
    recorder.end();
    expect(versions()).toEqual(["user: secret work|b"]);
  }));
