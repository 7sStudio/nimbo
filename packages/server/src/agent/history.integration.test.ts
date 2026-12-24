// A chat turn and local history, over a scripted model: the turn is one version with its prompt, goes back to before
// any message, and is undone long after the chat forgot what it did.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";

import type { AgentTurn } from "@jsnb/core";
import {
  agentAcceptTurn,
  agentPrompt,
  agentReset,
  agentRevertTurn,
  agentState,
  settingsSet,
} from "@jsnb/core";
import type { Workspace } from "@jsnb/test-tools/workspace";
import { withWorkspace } from "@jsnb/test-tools/workspace";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import type { Daemon } from "../fixtures/daemon.js";
import { startDaemon } from "../fixtures/daemon.js";
import { resetProviderCache } from "./detect.js";
import { resetModelsCache } from "./models.js";

afterEach(() => {
  resetProviderCache();
  resetModelsCache();
});

const notebook = "a.nimbo.ts";
type ToolCall = { readonly name: string; readonly input: Record<string, unknown> };

/** A model that answers each prompt with the tool calls it holds as JSON, then "Done."; answers its base URL. */
async function scriptedModel(): Promise<string> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const { messages = [] } = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
        messages?: { role: string; content?: string }[];
      };
      const last = messages.at(-1);
      const script =
        last?.role === "user" ? /CALLS(\[.*\])END/su.exec(last.content ?? "")?.[1] : undefined;
      const calls = script === undefined ? [] : (JSON.parse(script) as ToolCall[]);
      res.setHeader("content-type", "application/json");
      const message =
        calls.length === 0
          ? { role: "assistant", content: "Done." }
          : {
              role: "assistant",
              content: null,
              tool_calls: calls.map(({ name, input }, at) => ({
                id: `call_${String(at)}`,
                type: "function",
                function: { name, arguments: JSON.stringify({ notebook, ...input }) },
              })),
            };
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  return `http://127.0.0.1:${String(typeof address === "object" && address !== null ? address.port : 0)}/v1`;
}

const turnsOf = async (daemon: Daemon): Promise<readonly AgentTurn[]> =>
  (await daemon.client.call(agentState, { notebook })).turns;

/** Sends a prompt whose turn makes `calls`, and waits for its end. */
async function ask(daemon: Daemon, words: string, calls: readonly ToolCall[]): Promise<AgentTurn> {
  const { runId } = await daemon.client.call(agentPrompt, {
    notebook,
    prompt: `${words} CALLS${JSON.stringify(calls)}END`,
    provider: "http",
  });
  return vi.waitFor(
    async () => {
      const turn = (await turnsOf(daemon)).find((each) => each.id === runId);
      expect(turn?.status).toBe("ok");
      if (turn === undefined) throw new Error("no turn");
      return turn;
    },
    { timeout: 10_000, interval: 20 },
  );
}

const sources = async (daemon: Daemon): Promise<string[]> =>
  (await daemon.client.notebook.get({ notebook })).notebook.cells.map((cell) => cell.source);

const withChat = (
  run: (
    daemon: Daemon,
    /** Restarts the daemon, `between` run while it is stopped. */
    again: (between: () => Promise<void>) => Promise<Daemon>,
    ws: Workspace,
  ) => Promise<void>,
): Promise<void> =>
  withWorkspace(async (ws) => {
    const url = await scriptedModel();
    let daemon = await startDaemon(ws);
    await daemon.client.call(settingsSet, { key: "agent.http.baseUrl", value: url, scope: "user" });
    await daemon.client.notebook.create({ path: notebook });
    await run(
      daemon,
      async (between) => {
        await daemon.stop();
        await between();
        daemon = await startDaemon(ws);
        await daemon.client.notebook.open({ path: notebook });
        return daemon;
      },
      ws,
    );
  });

it("goes back to before any message, even the first in an empty notebook, and forward again", () =>
  withChat(async (daemon) => {
    const you = daemon.socket({ client: "ui" });
    const first = await ask(daemon, "add one", [
      { name: "cell_add", input: { type: "server", source: "const one = 1;" } },
    ]);
    const cell = first.changedCells?.[0] ?? "";
    await you.cell.update({ notebook, cell, source: "const one = 1; // mine" });
    const second = await ask(daemon, "add two", [
      { name: "cell_add", input: { type: "server", source: "const two = 2;" } },
      { name: "cell_update", input: { cell, source: "const uno = 1;" } },
    ]);
    const { versions } = await daemon.client.history.list({ notebook });
    expect(versions.map((each) => [each.by, each.run, each.agent])).toEqual([
      ["agent", second.id, "http"],
      ["user", undefined, undefined],
      ["agent", first.id, "http"],
      ["user", undefined, undefined],
    ]);
    expect(versions[0]?.prompt).toContain("add two");
    expect(versions[0]?.changes).toHaveLength(2);
    await you.history.restore({ notebook, version: second.before ?? 0 });
    expect(await sources(daemon)).toEqual(["const one = 1; // mine"]);
    await you.history.restore({ notebook, version: first.before ?? 0 });
    expect(await sources(daemon)).toEqual([]);
    await you.history.restore({ notebook, version: versions[0]?.id ?? 0 });
    expect(await sources(daemon)).toEqual(["const uno = 1;", "const two = 2;"]);
  }));

it("a turn that only reads leaves no version", () =>
  withChat(async (daemon) => {
    const you = daemon.socket({ client: "ui" });
    await you.cell.add({ notebook, type: "server", source: "1" });
    await ask(daemon, "look", [{ name: "notebook_get", input: {} }]);
    expect((await daemon.client.history.list({ notebook })).versions).toHaveLength(1);
  }));

it("undoes a turn the chat no longer has the notebook of, and leaves what you changed since", () =>
  withChat(async (daemon, again, ws) => {
    const you = daemon.socket({ client: "ui" });
    const add = async (source: string) =>
      (await you.cell.add({ notebook, type: "server", source })).cell.id;
    const [a, b, c, d] = [await add("a"), await add("b\n2\n3"), await add("c"), await add("d")];
    const turn = await ask(daemon, "rework", [
      { name: "cell_update", input: { cell: a, source: "A" } },
      { name: "cell_update", input: { cell: b, source: "B\n2\nthree" } },
      { name: "cell_delete", input: { cell: c } },
      { name: "cell_update", input: { cell: d, source: "D" } },
      { name: "cell_add", input: { type: "server", source: "new" } },
    ]);
    // one change of b undone alone, d edited by hand
    await you.cell.reviewChange({ notebook, cell: b, line: 1, decision: "undo" });
    await you.cell.update({ notebook, cell: d, source: "D, mine" });
    expect(await sources(daemon)).toEqual(["A", "b\n2\nthree", "D, mine", "new"]);
    const later = await again(async () => {
      // what the chat keeps to undo a turn with goes: too many turns since
      const files = await readdir(ws.path(".nimbo/state"));
      let dropped = 0;
      for (const file of files) {
        const path = ws.path(".nimbo/state", file);
        const { checkpoints, ...rest } = JSON.parse(await readFile(path, "utf8")) as {
          checkpoints?: object;
        };
        if (checkpoints === undefined) continue;
        dropped += Object.keys(checkpoints).length;
        await writeFile(path, JSON.stringify(rest));
      }
      expect(dropped).toBe(1);
    });
    const done = await later.client.call(agentRevertTurn, { notebook, runId: turn.id });
    expect(done).toMatchObject({ kept: [d], reverted: 4 });
    expect(await sources(later)).toEqual(["a", "b\n2\n3", "c", "D, mine"]);
    const [last] = (await later.client.history.list({ notebook })).versions;
    expect(last).toMatchObject({ by: "user", kind: "undo" });
  }));

it("undoes a turn whole after one of its changes was undone and that taken back", () =>
  withChat(async (daemon) => {
    const you = daemon.socket({ client: "ui" });
    const { cell } = await you.cell.add({ notebook, type: "server", source: "a\n-\nb" });
    const ref = { notebook, cell: cell.id };
    const turn = await ask(daemon, "both", [
      { name: "cell_update", input: { cell: cell.id, source: "A\n-\nB" } },
    ]);
    await you.cell.reviewChange({ ...ref, line: 1, decision: "undo" });
    await you.cell.update({ ...ref, source: "A\n-\nB" });
    const done = await daemon.client.call(agentRevertTurn, { notebook, runId: turn.id });
    expect(done).toEqual({ reverted: 1, kept: [] });
    expect(await sources(daemon)).toEqual(["a\n-\nb"]);
  }));

it("undoing a turn leaves an earlier turn's changes of the same cell to review", () =>
  withChat(async (daemon) => {
    const you = daemon.socket({ client: "ui" });
    const { cell } = await you.cell.add({ notebook, type: "server", source: "a\n-\nb" });
    const { cell: kept } = await you.cell.add({ notebook, type: "server", source: "x" });
    const both = (source: string, other: string): ToolCall[] => [
      { name: "cell_update", input: { cell: cell.id, source } },
      { name: "cell_update", input: { cell: kept.id, source: other } },
    ];
    const first = await ask(daemon, "first", both("A\n-\nb", "y"));
    const second = await ask(daemon, "second", both("A\n-\nB", "z"));
    const editOf = async (id: string) =>
      (await daemon.client.cell.get({ notebook, cell: id })).cell.meta.lastEdit;
    await daemon.client.call(agentRevertTurn, { notebook, runId: second.id });
    expect(await sources(daemon)).toEqual(["A\n-\nb", "y"]);
    expect(await editOf(cell.id)).toMatchObject({
      by: "agent",
      review: { previousSource: "a\n-\nb", lines: [{ from: 1, to: 1 }] },
    });
    expect(await daemon.client.call(agentAcceptTurn, { notebook, runId: first.id })).toEqual({
      accepted: 2,
    });
    const third = await ask(daemon, "third", both("A\n-\nB", "z"));
    await daemon.client.cell.markReviewed({ notebook, cell: kept.id });
    await daemon.client.call(agentRevertTurn, { notebook, runId: third.id });
    expect((await editOf(kept.id))?.review).toBeUndefined();
    expect((await editOf(cell.id))?.review).toBeUndefined();
  }));

it("a turn already put back by hand is undone, not kept", () =>
  withChat(async (daemon) => {
    const you = daemon.socket({ client: "ui" });
    const { cell } = await you.cell.add({ notebook, type: "server", source: "a" });
    const turn = await ask(daemon, "change it", [
      { name: "cell_update", input: { cell: cell.id, source: "b" } },
    ]);
    await you.cell.update({ notebook, cell: cell.id, source: "a" });
    const done = await daemon.client.call(agentRevertTurn, { notebook, runId: turn.id });
    expect(done).toEqual({ reverted: 0, kept: [] });
    expect((await turnsOf(daemon))[0]?.reverted).toBe(true);
  }));

it("keeping a turn leaves an edit made outside the chat since to review", () =>
  withChat(async (daemon) => {
    const you = daemon.socket({ client: "ui" });
    const { cell } = await you.cell.add({ notebook, type: "server", source: "a" });
    const { cell: other } = await you.cell.add({ notebook, type: "server", source: "x" });
    const turn = await ask(daemon, "change both", [
      { name: "cell_update", input: { cell: cell.id, source: "b" } },
      { name: "cell_update", input: { cell: other.id, source: "y" } },
    ]);
    await new Promise((done) => setTimeout(done, 20));
    const outside = daemon.http({ client: "cli", agent: "codex" });
    await outside.cell.update({ notebook, cell: cell.id, source: "c" });
    expect(await daemon.client.call(agentAcceptTurn, { notebook, runId: turn.id })).toEqual({
      accepted: 1,
    });
    const now = (await daemon.client.cell.get({ notebook, cell: cell.id })).cell;
    expect(now.meta.lastEdit).toMatchObject({ agent: "codex", review: { previousSource: "a" } });
  }));

it("keeps its versions when the chat is cleared", () =>
  withChat(async (daemon) => {
    const turn = await ask(daemon, "add", [
      { name: "cell_add", input: { type: "server", source: "1" } },
    ]);
    await daemon.client.call(agentReset, { notebook });
    const { versions } = await daemon.client.history.list({ notebook });
    expect(versions[0]).toMatchObject({ run: turn.id, by: "agent" });
  }));

it("the agent itself can look back and bring back", () =>
  withChat(async (daemon) => {
    const you = daemon.socket({ client: "ui" });
    const { cell } = await you.cell.add({ notebook, type: "server", source: "good" });
    const { versions } = await daemon.client.history.list({ notebook });
    await you.cell.update({ notebook, cell: cell.id, source: "bad" });
    const turn = await ask(daemon, "bring the good one back", [
      { name: "history_list", input: {} },
      { name: "history_diff", input: { version: versions[0]?.id, against: "now" } },
      { name: "history_restore", input: { version: versions[0]?.id } },
      { name: "history_clear", input: {} },
    ]);
    expect(await sources(daemon)).toEqual(["good"]);
    expect(turn.changedCells).toEqual([cell.id]);
    expect(turn.steps.map((step) => step.status)).toEqual(["ok", "ok", "ok", "error"]);
    const [last] = (await daemon.client.history.list({ notebook })).versions;
    expect(last).toMatchObject({ kind: "restore", run: turn.id, by: "agent" });
  }));
