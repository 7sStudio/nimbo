// Live Agent security and reliability tests: prompt redaction, valid route/env guidance,
// staged HTTP conversation updates, core vs all tool modes, and checkpoint persistence.
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Cell, Execution, NotebookState, Settings } from "@jsnb/core";
import { emptyAgentState, settingsDefaults } from "@jsnb/core";
import { afterEach, describe, expect, it } from "vitest";

import type { Session } from "../notebook/session/session.js";
import type { DriverCallbacks } from "./cliDriver.js";
import { commandsForMode, runHttpAgent, type HttpConversation } from "./httpDriver.js";
import { resolveMcpCommand } from "./mcpConfig.js";
import { hydrateMentions } from "./mentions.js";
import {
  agentStateFile,
  loadPersistedAgentBundleSync,
  movePersistedAgentState,
  savePersistedAgentState,
  type TurnCheckpoint,
} from "./persist.js";
import { buildSystemPrompt, buildTurnPrompt } from "./prompt.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const SECRET = "sk-live-SUPERSECRET9999";
const redact = (text: string): string => text.replaceAll(SECRET, "[REDACTED]");

function sampleCell(overrides: Partial<Cell> = {}): Cell {
  return {
    id: "c_aaaaaa",
    type: "server",
    source: `const key = "${SECRET}";\nkey`,
    index: 0,
    meta: {},
    status: "error",
    stale: false,
    lastExecution: null,
    ...overrides,
  };
}

function sampleNotebook(cells: readonly Cell[]): NotebookState {
  return {
    path: "demo.nimbo.ts",
    cells: [...cells],
    kernel: {
      state: "idle",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      executing: null,
      inspectorUrl: null,
    },
    realm: { attached: false, kind: null, attachedAt: null },
    savedAt: null,
    dirty: false,
  };
}

const httpSettings: Settings = {
  ...settingsDefaults(),
  "agent.http.baseUrl": "http://example.test/v1",
  "agent.http.model": "test-model",
  "agent.http.apiKeyEnv": "",
  "agent.http.format": "openai",
};

const noopCallbacks: DriverCallbacks = {
  onSessionId: () => undefined,
  onStepStart: () => undefined,
  onStepDone: () => undefined,
  onText: () => undefined,
  onActiveCell: () => undefined,
};

describe("agent prompt security and accuracy", () => {
  it("documents 2-arg route() and env.KEY without invalid 3-arg route() or process.env.KEY", () => {
    const prompt = buildSystemPrompt({
      notebook: sampleNotebook([]),
      workspaceRoot: "/tmp/ws",
      access: "notebook",
      diagnostics: [],
      errors: [],
      userPrompt: "help",
    });
    expect(prompt).toContain('route("GET /hello"');
    expect(prompt).toContain("env.KEY");
    expect(prompt).not.toContain('route("GET", "/hello"');
    expect(prompt).not.toContain("process.env.KEY");
  });

  it("redacts secrets in runtime errors, diagnostics, target cell source, first-line summaries, and prior turns", () => {
    const cell = sampleCell();
    const prompt = buildTurnPrompt({
      notebook: sampleNotebook([cell]),
      workspaceRoot: "/tmp/ws",
      access: "notebook",
      targetCell: "c_aaaaaa",
      errors: [
        {
          cell: "c_aaaaaa",
          error: {
            name: "Error",
            message: `Auth failed with ${SECRET}`,
            raw: `Error: Auth failed with ${SECRET}`,
            frames: [{ file: `file-${SECRET}.ts`, line: 1, col: 1 }],
          },
        },
      ],
      diagnostics: [
        {
          cell: "c_aaaaaa",
          diagnostics: [
            {
              range: { start: { line: 1, character: 1 }, end: { line: 1, character: 5 } },
              severity: "error",
              message: `Cannot use ${SECRET}`,
              code: 1001,
              source: "ts",
            },
          ],
        },
      ],
      priorTurns: [
        {
          id: "ag_1",
          prompt: `check ${SECRET}`,
          provider: "http",
          access: "notebook",
          status: "ok",
          startedAt: "2026-01-01T00:00:00.000Z",
          steps: [],
          text: `saw ${SECRET}`,
        },
      ],
      userPrompt: "fix the error",
      redact,
    });
    expect(prompt).not.toContain(SECRET);
    expect(prompt).toContain("[REDACTED]");
  });

  it("redacts @cell mention sources, diagnostics, execution errors, and keeps runtime outputs alongside errors", async () => {
    const cell = sampleCell({ meta: { title: "Secret loader" } });
    const execution: Execution = {
      id: "ex_1",
      cell: "c_aaaaaa",
      status: "error",
      startedAt: "2026-01-01T00:00:00.000Z",
      outputs: [{ kind: "stream", stream: "stdout", text: `loaded ${SECRET}\n` }],
      error: {
        name: "Error",
        message: `leaked ${SECRET}`,
        raw: `Error: leaked ${SECRET}`,
        frames: [],
      },
    };
    const fakeSession = {
      outputs: () => execution,
    } as unknown as Session;
    const hydrated = await hydrateMentions({
      mentions: [{ kind: "cell", cell: "c_aaaaaa" }],
      session: fakeSession,
      notebook: sampleNotebook([cell]),
      workspaceRoot: "/tmp/ws",
      diagnostics: [
        {
          cell: "c_aaaaaa",
          diagnostics: [
            {
              range: { start: { line: 1, character: 1 }, end: { line: 1, character: 5 } },
              severity: "error",
              message: `diag ${SECRET}`,
              code: 1001,
              source: "ts",
            },
          ],
        },
      ],
      errors: [
        {
          cell: "c_aaaaaa",
          error: {
            name: "Error",
            message: `leaked ${SECRET}`,
            raw: `Error: leaked ${SECRET}`,
            frames: [],
          },
        },
      ],
      redact,
    });
    expect(hydrated).toHaveLength(1);
    const content = hydrated[0]?.content ?? "";
    expect(content).not.toContain(SECRET);
    expect(content).toContain("[REDACTED]");
    expect(content).toContain('Cell #1 (id=c_aaaaaa, type=server, title="Secret loader"');
    expect(content).toContain("lines=1..2");
    expect(content).toContain("1 | const key =");
    expect(content).toContain("Last runtime error:");
    expect(content).toContain("Last runtime outputs:");
    expect(content).toContain("[stdout] loaded [REDACTED]");
  });

  it("hydrates markdown @cell with md fence and hydrates @errors across notebook or clean state", async () => {
    const mdCell = sampleCell({
      id: "c_md0001",
      type: "markdown",
      source: "# Overview\nDetails here",
      status: "idle",
    });
    const fakeSession = { outputs: () => null } as unknown as Session;
    const clean = await hydrateMentions({
      mentions: [{ kind: "cell", cell: "c_md0001" }, { kind: "errors" }],
      session: fakeSession,
      notebook: sampleNotebook([mdCell]),
      workspaceRoot: "/tmp/ws",
      diagnostics: [],
      errors: [],
      redact,
    });
    expect(clean).toHaveLength(2);
    expect(clean[0]?.content).toContain("```md\n1 | # Overview\n2 | Details here\n```");
    expect(clean[1]?.label).toBe("@errors");
    expect(clean[1]?.content).toContain("No current errors");

    const errCell = sampleCell({ id: "c_err001", index: 1 });
    const withErrors = await hydrateMentions({
      mentions: [{ kind: "errors" }],
      session: fakeSession,
      notebook: sampleNotebook([mdCell, errCell]),
      workspaceRoot: "/tmp/ws",
      diagnostics: [
        {
          cell: "c_err001",
          diagnostics: [
            {
              range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } },
              severity: "error",
              message: `TS fail ${SECRET}`,
              code: 2304,
              source: "ts",
            },
          ],
        },
      ],
      errors: [
        {
          cell: "c_err001",
          error: {
            name: "TypeError",
            message: `Boom ${SECRET}`,
            raw: `TypeError: Boom ${SECRET}`,
            frames: [],
          },
        },
      ],
      redact,
    });
    expect(withErrors).toHaveLength(1);
    expect(withErrors[0]?.content).toContain("Cell #2 (id=c_err001");
    expect(withErrors[0]?.content).toContain("TS fail [REDACTED]");
    expect(withErrors[0]?.content).toContain("TypeError: Boom [REDACTED]");
    expect(withErrors[0]?.content).not.toContain(SECRET);
  });

  it("emits SELECTED CODE RANGE with redacted snippet, clipped numbered context for large cells, and mode directives", () => {
    const bigLines = Array.from(
      { length: 240 },
      (_, i) => `const v${String(i + 1)} = ${String(i + 1)};`,
    );
    const bigCell = sampleCell({
      id: "c_big001",
      type: "server",
      source: bigLines.join("\n"),
      meta: { title: "Big calculation" },
      status: "idle",
    });

    const turnPrompt = buildTurnPrompt({
      notebook: sampleNotebook([bigCell]),
      workspaceRoot: "/tmp/ws",
      access: "notebook",
      targetCell: "c_big001",
      selection: {
        cell: "c_big001",
        startLine: 100,
        endLine: 102,
        text: `const secret = "${SECRET}";\nconst v101 = 101;`,
      },
      diagnostics: [],
      errors: [],
      userPrompt: "optimize this",
      redact,
    });
    expect(turnPrompt).toContain("SELECTED CODE RANGE:");
    expect(turnPrompt).toContain('Cell #1 (id=c_big001, type=server, title="Big calculation"');
    expect(turnPrompt).toContain("Lines: L100–L102");
    expect(turnPrompt).toContain("Cell source (lines 75–127 of 240):");
    expect(turnPrompt).toContain("75 | const v75 = 75;");
    expect(turnPrompt).toContain("127 | const v127 = 127;");
    expect(turnPrompt).not.toContain("1 | const v1 = 1;");
    expect(turnPrompt).not.toContain("TARGET CELL");
    expect(turnPrompt).not.toContain(SECRET);
    expect(turnPrompt).toContain("[REDACTED]");

    const sysAgentSel = buildSystemPrompt({
      notebook: sampleNotebook([bigCell]),
      workspaceRoot: "/tmp/ws",
      access: "notebook",
      mode: "agent",
      selection: { cell: "c_big001", startLine: 10, endLine: 10, text: "const v10 = 10;" },
      diagnostics: [],
      errors: [],
      userPrompt: "rename",
    });
    expect(sysAgentSel).toContain("Edit strictly within the selected range");

    const sysAsk = buildSystemPrompt({
      notebook: sampleNotebook([bigCell]),
      workspaceRoot: "/tmp/ws",
      access: "notebook",
      mode: "ask",
      cliCommand: "nimbo",
      diagnostics: [],
      errors: [],
      userPrompt: "explain",
    });
    expect(sysAsk).toContain("OPERATING MODE: ASK");
    expect(sysAsk).toContain("NEVER create, edit, delete, move, format, or run notebook cells");
    expect(sysAsk).not.toContain("MANDATORY DEBUG LOOP");

    const sysPlan = buildSystemPrompt({
      notebook: sampleNotebook([bigCell]),
      workspaceRoot: "/tmp/ws",
      access: "notebook",
      mode: "plan",
      cliCommand: "nimbo",
      diagnostics: [],
      errors: [],
      userPrompt: "plan refactor",
    });
    expect(sysPlan).toContain("OPERATING MODE: PLAN");
    expect(sysPlan).toContain("numbered step-by-step plan");
    expect(sysPlan).not.toContain("MANDATORY DEBUG LOOP");
  });
});

describe("httpDriver staging and access", () => {
  it("gives the core tools, and every public one with full access", async () => {
    const seenToolCounts: Record<string, number> = {};
    const fetchMock: typeof fetch = (_url, init) => {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        tools?: { function?: { name?: string } }[];
      };
      const names = (body.tools ?? []).map((t) => t.function?.name ?? "");
      seenToolCounts[names.includes("git_info") ? "all" : "core"] = names.length;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "ok" } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    };

    const runOnce = (access: "notebook" | "full") =>
      runHttpAgent({
        settings: httpSettings,
        model: "test-model",
        systemPrompt: "sys",
        turnPrompt: "hi",
        access,
        conversation: { messages: [] },
        dispatch: () => Promise.resolve({ ok: true, result: {} }),
        signal: new AbortController().signal,
        callbacks: noopCallbacks,
        fetchImpl: fetchMock,
      });

    await runOnce("notebook");
    await runOnce("full");
    expect(seenToolCounts.core).toBe(32);
    expect((seenToolCounts.all ?? 0) > 32).toBe(true);
  });

  it("mechanically excludes mutating and destructive commands in plan and ask modes without full access", async () => {
    for (const mode of ["plan", "ask"] as const) {
      for (const access of ["notebook", "workspace"] as const) {
        const cmds = commandsForMode(access, mode);
        expect(cmds.length).toBe(18);
        expect(cmds.every((c) => !c.tags.mutating && !c.tags.destructive)).toBe(true);
        const names = cmds.map((c) => c.name);
        expect(names).toContain("notebook.get");
        expect(names).toContain("notebook.diagnostics");
        expect(names).toContain("notebook.search");
        expect(names).toContain("kernel.scope");
        expect(names).not.toContain("cell.patch");
        expect(names).not.toContain("cell.update");
        expect(names).not.toContain("cell.add");
        expect(names).not.toContain("cell.delete");
        expect(names).not.toContain("cell.run");
        expect(names).not.toContain("notebook.run");
        expect(names).not.toContain("secrets.set");
        expect(names).not.toContain("settings.get");
      }
    }

    const seenInPlan: string[] = [];
    const fetchMock: typeof fetch = (_url, init) => {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        tools?: { function?: { name?: string } }[];
      };
      seenInPlan.push(...(body.tools ?? []).map((t) => t.function?.name ?? ""));
      return Promise.resolve(
        new Response(
          JSON.stringify({ choices: [{ message: { role: "assistant", content: "1. Step one" } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    };
    await runHttpAgent({
      settings: httpSettings,
      model: "test-model",
      systemPrompt: "sys",
      turnPrompt: "plan it",
      access: "workspace",
      mode: "plan",
      conversation: { messages: [] },
      dispatch: () => Promise.resolve({ ok: true, result: {} }),
      signal: new AbortController().signal,
      callbacks: noopCallbacks,
      fetchImpl: fetchMock,
    });
    expect(seenInPlan).toContain("notebook_get");
    expect(seenInPlan).not.toContain("cell_update");
    expect(seenInPlan).not.toContain("cell_delete");
    expect(seenInPlan).not.toContain("notebook_run");
  });

  it.each(["openai", "anthropic"] as const)(
    "a stop during a round's first tool call runs none of the others (%s)",
    async (format) => {
      const controller = new AbortController();
      const calls = ["one", "two", "three"];
      const input = { notebook: "a.nimbo.ts" };
      const answer =
        format === "openai"
          ? {
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: null,
                    tool_calls: calls.map((id) => ({
                      id,
                      type: "function",
                      function: { name: "notebook_get", arguments: JSON.stringify(input) },
                    })),
                  },
                },
              ],
            }
          : { content: calls.map((id) => ({ type: "tool_use", id, name: "notebook_get", input })) };
      let ran = 0;
      await expect(
        runHttpAgent({
          settings: { ...httpSettings, "agent.http.format": format },
          model: "test-model",
          systemPrompt: "sys",
          turnPrompt: "hi",
          conversation: { messages: [] },
          dispatch: () => {
            ran += 1;
            controller.abort();
            return Promise.resolve({ ok: true, result: {} });
          },
          signal: controller.signal,
          callbacks: noopCallbacks,
          fetchImpl: () => Promise.resolve(Response.json(answer)),
        }),
      ).rejects.toThrow(/abort/iu);
      expect(ran).toBe(1);
    },
  );

  it("does not corrupt conversation.messages when aborted mid-turn after a tool call", async () => {
    const conversation: HttpConversation = {
      messages: [
        { role: "user", content: "earlier" },
        { role: "assistant", content: "done" },
      ],
    };
    const controller = new AbortController();
    let round = 0;
    const fetchMock: typeof fetch = () => {
      round += 1;
      if (round === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: "call_1",
                        type: "function",
                        function: { name: "notebook_get", arguments: '{"notebook":"a.nimbo.ts"}' },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.reject(new Error("aborted"));
    };

    await expect(
      runHttpAgent({
        settings: httpSettings,
        model: "test-model",
        systemPrompt: "sys",
        turnPrompt: "do work",
        access: "notebook",
        conversation,
        dispatch: () => {
          controller.abort();
          return Promise.resolve({ ok: true, result: { notebook: {} } });
        },
        signal: controller.signal,
        callbacks: noopCallbacks,
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow();

    expect(conversation.messages).toEqual([
      { role: "user", content: "earlier" },
      { role: "assistant", content: "done" },
    ]);
  });

  it("passes --tools=<mode> in resolveMcpCommand when specified", () => {
    expect(resolveMcpCommand("core").args).toContain("--tools=core");
    expect(resolveMcpCommand("readonly").args).toContain("--tools=readonly");
    expect(resolveMcpCommand("all").args).toContain("--tools=all");
  });
});

describe("agent state and checkpoint persistence", () => {
  it("persists redacted checkpoints and migrates state on notebook rename", async () => {
    const root = await mkdtemp(join(tmpdir(), "nimbo-agent-persist-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));

    const checkpoint: TurnCheckpoint = {
      beforeCells: [
        {
          id: "c_aaaaaa",
          type: "server",
          source: `const s = "${SECRET}";`,
          meta: { title: `secret ${SECRET}` },
        },
      ],
      addedIds: [],
      editedIds: ["c_aaaaaa"],
      deletedIds: [],
      afterStamps: { c_aaaaaa: { type: "server", hash: "abc123" } },
    };

    await savePersistedAgentState(
      root,
      "old.nimbo.ts",
      {
        ...emptyAgentState,
        turns: [
          {
            id: "ag_1",
            prompt: `use ${SECRET}`,
            cell: "c_aaaaaa",
            selection: {
              cell: "c_aaaaaa",
              startLine: 1,
              endLine: 2,
              text: `const leaked = "${SECRET}";`,
            },
            mentions: [{ kind: "errors" }],
            mode: "plan",
            provider: "claude",
            access: "notebook",
            status: "ok",
            startedAt: "2026-01-01T00:00:00.000Z",
            steps: [],
            text: `done ${SECRET}`,
          },
        ],
        sessionId: "sess_1",
        sessionProvider: "claude",
      },
      redact,
      new Map([["ag_1", checkpoint]]),
    );

    const rawOnDisk = await readFile(agentStateFile(root, "old.nimbo.ts"), "utf8");
    expect(rawOnDisk).not.toContain(SECRET);

    const loaded = loadPersistedAgentBundleSync(root, "old.nimbo.ts");
    expect(loaded).not.toBeNull();
    expect(loaded?.state.turns).toHaveLength(1);
    expect(loaded?.state.turns[0]?.prompt).not.toContain(SECRET);
    expect(loaded?.state.turns[0]?.selection?.text).toBe('const leaked = "[REDACTED]";');
    expect(loaded?.state.turns[0]?.mentions).toEqual([{ kind: "errors" }]);
    expect(loaded?.state.turns[0]?.mode).toBe("plan");
    expect(loaded?.checkpoints.size).toBe(1);
    expect(loaded?.checkpoints.get("ag_1")?.beforeCells[0]?.source).not.toContain(SECRET);
    // masked code is never put back in the cell
    expect(loaded?.checkpoints.get("ag_1")?.beforeCells[0]?.redacted).toBe(true);
    expect(loaded?.checkpoints.get("ag_1")?.afterStamps?.c_aaaaaa?.hash).toBe("abc123");

    await movePersistedAgentState(root, "old.nimbo.ts", "renamed.nimbo.ts");
    expect(loadPersistedAgentBundleSync(root, "old.nimbo.ts")).toBeNull();
    expect(loadPersistedAgentBundleSync(root, "renamed.nimbo.ts")?.checkpoints.size).toBe(1);
  });
});
