// The built process entry, dist/main.js, as an agent runs it (after `pnpm build`; mcp:integration):
// the SDK's own client over the child's real stdio pipes lists the tools and calls them on a running daemon, the
// edits carrying the client's name; a mutating tool with no daemon forks the server's built entry (@jsnb/server/main,
// no NIMBO_DAEMON_ENTRY); closing its input ends it with 0, and so does an agent that stops reading, quietly. This is
// what proves src/main.ts's wiring.
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { coreToolCommands, publicCommands } from "@jsnb/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { withDaemon } from "@jsnb/test-daemon";
import type { Workspace } from "@jsnb/test-tools/workspace";
import { withWorkspace } from "@jsnb/test-tools/workspace";
import { describe, expect, it, onTestFinished } from "vitest";

import { testEnv } from "./fixtures/mcp.js";
import { StdioTransport } from "./server/stdio.js";

const coreToolCount = coreToolCommands.size;
const readonlyToolCount = publicCommands().filter(
  (c) => coreToolCommands.has(c.name) && !c.tags.mutating && !c.tags.destructive,
).length;
const allToolCount = publicCommands().length;

const entry = fileURLToPath(new URL("../dist/main.js", import.meta.url));

type Running = {
  readonly child: ChildProcess;
  readonly agent: Client;
  readonly exited: Promise<number | null>;
  readonly stderr: () => string;
};

/** `node dist/main.js` in the workspace with an environment of its own, an SDK client on its pipes. */
async function served(ws: Workspace, cwd = ws.dir, args: readonly string[] = []): Promise<Running> {
  const child = spawn(process.execPath, [entry, ...args], {
    cwd,
    env: testEnv(ws.dir),
    stdio: "pipe",
  });
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", resolve);
  });
  const agent = new Client({ name: "claude-code", version: "1.0.0" });
  await agent.connect(new StdioTransport(child.stdout, child.stdin));
  return { child, agent, exited, stderr: () => stderr };
}

describe("dist/main.js", () => {
  it("serves the tools to an agent over stdio, and exits 0 once the agent closes its input", async () => {
    await withDaemon(async (daemon, ws) => {
      await daemon.client.notebook.create({ path: "a.jsnb" });
      const { child, agent, exited, stderr } = await served(ws);
      expect((await agent.listTools()).tools).toHaveLength(coreToolCount);
      await expect(
        agent.callTool({ name: "notebook_delete", arguments: { path: "a.jsnb" } }),
      ).rejects.toThrow(/Unknown tool|notebook_delete/u);
      await expect(
        agent.callTool({ name: "secrets_set", arguments: { name: "K", value: "v" } }),
      ).rejects.toThrow(/Unknown tool|secrets_set/u);
      const info = await agent.callTool({ name: "workspace_info", arguments: {} });
      expect(info.structuredContent).toMatchObject({ root: await realpath(ws.dir) });
      const add = await agent.callTool({
        name: "cell_add",
        arguments: { notebook: "a.jsnb", type: "server", source: "const n = 1;\nn" },
      });
      expect(add.structuredContent).toMatchObject({
        cell: { meta: { lastEdit: { by: "agent", client: "mcp", agent: "claude-code" } } },
      });
      const addedId = (add.structuredContent as { cell: { id: string } }).cell.id;
      const patched = await agent.callTool({
        name: "cell_patch",
        arguments: {
          notebook: "a.jsnb",
          cell: addedId,
          edits: [{ oldText: "const n = 1;", newText: "const n = 7;" }],
        },
      });
      expect(patched.isError).toBeUndefined();
      expect(patched.structuredContent).toMatchObject({
        cell: { id: addedId, source: "const n = 7;\nn" },
        textHash: expect.any(String) as unknown,
      });
      child.stdin?.end();
      expect(await exited).toBe(0);
      expect(stderr()).toBe("");
    });
  });

  it("enforces read-only tools in both tools/list and tools/call with --tools=readonly", async () => {
    await withDaemon(async (daemon, ws) => {
      await daemon.client.notebook.create({ path: "ro.jsnb" });
      const { cell } = await daemon.client.cell.add({
        notebook: "ro.jsnb",
        type: "server",
        source: "const answer = 42;\nanswer",
        run: true,
      });
      const { child, agent, exited, stderr } = await served(ws, ws.dir, ["--tools=readonly"]);
      const listed = (await agent.listTools()).tools;
      expect(listed).toHaveLength(readonlyToolCount);
      expect(listed.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);

      const search = await agent.callTool({
        name: "notebook_search",
        arguments: { notebook: "ro.jsnb", query: "answer" },
      });
      expect(search.isError).toBeUndefined();
      expect(search.structuredContent).toMatchObject({
        matches: [
          { cell: cell.id, line: 1, text: "const answer = 42;" },
          { cell: cell.id, line: 2, text: "answer" },
        ],
        truncated: false,
      });

      const scope = await agent.callTool({
        name: "kernel_scope",
        arguments: { notebook: "ro.jsnb", realm: "server" },
      });
      expect(scope.isError).toBeUndefined();

      for (const blocked of ["cell_patch", "cell_update", "cell_add", "cell_run", "notebook_run"]) {
        await expect(
          agent.callTool({ name: blocked, arguments: { notebook: "ro.jsnb" } }),
        ).rejects.toThrow(/Unknown tool/u);
      }

      child.stdin?.end();
      expect(await exited).toBe(0);
      expect(stderr()).toBe("");
    });
  });
});

describe("dist/main.js", () => {
  it("starts the daemon from the server's built entry for a mutating tool, and workspace_stop stops it with --tools all", async () => {
    await withWorkspace(async (ws) => {
      const { child, agent, exited } = await served(ws, ws.dir, ["--tools", "all"]);
      expect((await agent.listTools()).tools).toHaveLength(allToolCount);
      const set = await agent.callTool({
        name: "settings_set",
        arguments: { key: "editor.fontSize", value: 15 },
      });
      expect(set.isError).toBeUndefined();
      expect(existsSync(ws.path(".nimbo/server.json"))).toBe(true);
      expect(
        (await agent.callTool({ name: "workspace_stop", arguments: {} })).isError,
      ).toBeUndefined();
      await expect
        .poll(() => existsSync(ws.path(".nimbo/server.json")), { timeout: 10_000, interval: 20 })
        .toBe(false);
      child.stdin?.end();
      expect(await exited).toBe(0);
    });
  });
});

describe("dist/main.js", () => {
  it("ends quietly with 0 when the agent stops reading its answers (EPIPE)", async () => {
    await withWorkspace(async (ws) => {
      const { child, exited, stderr } = await served(ws);
      child.stdout?.destroy();
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" })}\n`);
      expect(await exited).toBe(0);
      expect(stderr()).toBe("");
    });
  });
});

describe("dist/main.js", () => {
  it("answers WorkingFolderGone, and keeps serving, when its working folder was deleted under it", async () => {
    await withWorkspace(async (ws) => {
      await mkdir(ws.path("gone"));
      const { child, agent, exited } = await served(ws, ws.path("gone"));
      await rm(ws.path("gone"), { recursive: true });
      const info = await agent.callTool({ name: "workspace_info", arguments: {} });
      expect(info.isError).toBe(true);
      expect(info.content).toEqual([
        { type: "text", text: expect.stringContaining('"name":"WorkingFolderGone"') as unknown },
      ]);
      expect((await agent.listTools()).tools).toHaveLength(coreToolCount);
      child.stdin?.end();
      expect(await exited).toBe(0);
    });
  });
});

describe("dist/main.js", () => {
  it("answers what an agent piped in before closing its input (printf … | nimbo mcp), then exits 0", async () => {
    await withDaemon(async (_daemon, ws) => {
      const child = spawn(process.execPath, [entry], { cwd: ws.dir, env: testEnv(ws.dir) });
      onTestFinished(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      });
      const lines: unknown[] = [];
      createInterface({ input: child.stdout }).on("line", (line) => lines.push(JSON.parse(line)));
      const exited = new Promise<number | null>((resolve) => {
        child.once("exit", resolve);
      });
      const request = (id: number, method: string, params: object) =>
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
      child.stdin.end(
        request(1, "initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "printf", version: "1" },
        }) + request(2, "tools/call", { name: "workspace_info", arguments: {} }),
      );
      expect(await exited).toBe(0);
      expect(lines).toMatchObject([
        { id: 1 },
        { id: 2, result: { structuredContent: { pid: process.pid } } },
      ]);
    });
  });
});

describe("dist/main.js", () => {
  it("sends a result under the 128 KiB cap whole and refuses one past it, the session going on", async () => {
    await withDaemon(async (daemon, ws) => {
      await daemon.client.notebook.create({ path: "big.jsnb" });
      const { child, agent, exited } = await served(ws);
      const html = (kibibytes: number) =>
        `display.html("<p>" + "x".repeat(${String(kibibytes)} * 1024) + "</p>")`;
      const add = (source: string) => ({ notebook: "big.jsnb", type: "server", source, run: true });
      const whole = await agent.callTool({ name: "cell_add", arguments: add(html(40)) });
      expect(whole.structuredContent).toMatchObject({ execution: { status: "ok" } });
      const refused = await agent.callTool({ name: "cell_add", arguments: add(html(200)) });
      expect(refused.isError).toBe(true);
      expect(refused.content).toEqual([
        { type: "text", text: expect.stringContaining('"name":"ResultTooLarge"') as unknown },
      ]);
      expect((await agent.listTools()).tools).toHaveLength(coreToolCount);
      child.stdin?.end();
      expect(await exited).toBe(0);
    });
  });
});
