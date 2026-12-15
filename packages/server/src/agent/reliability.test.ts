// Live Agent security and reliability tests: prompt redaction, valid route/env guidance,
// staged HTTP conversation updates, core vs all tool modes, and checkpoint persistence.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Cell, NotebookState, Settings } from "@jsnb/core";
import { emptyAgentState, settingsDefaults } from "@jsnb/core";
import { afterEach, describe, expect, it } from "vitest";

import type { Session } from "../notebook/session/session.js";
import type { DriverCallbacks } from "./cliDriver.js";
import { runHttpAgent, type HttpConversation } from "./httpDriver.js";
import { resolveMcpCommand } from "./mcpConfig.js";
import { hydrateMentions } from "./mentions.js";
import {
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
      scope: "notebook",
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
      scope: "notebook",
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
          scope: "notebook",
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

  it("redacts @cell mention sources, diagnostics, and execution errors", async () => {
    const cell = sampleCell();
    const fakeSession = {
      outputs: () => ({
        execution: {
          id: "ex_1",
          cell: "c_aaaaaa",
          status: "error",
          startedAt: "2026-01-01T00:00:00.000Z",
          outputs: [],
          error: {
            name: "Error",
            message: `leaked ${SECRET}`,
            raw: `Error: leaked ${SECRET}`,
            frames: [],
          },
        },
      }),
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
    expect(hydrated[0]?.content).not.toContain(SECRET);
    expect(hydrated[0]?.content).toContain("[REDACTED]");
  });
});

describe("httpDriver staging and toolMode", () => {
  it("exposes 26 core tools in core mode and all public tools in all mode", async () => {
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

    const runOnce = (toolMode: "core" | "all") =>
      runHttpAgent({
        settings: httpSettings,
        model: "test-model",
        systemPrompt: "sys",
        turnPrompt: "hi",
        toolMode,
        conversation: { messages: [] },
        dispatch: () => Promise.resolve({ ok: true, result: {} }),
        signal: new AbortController().signal,
        callbacks: noopCallbacks,
        fetchImpl: fetchMock,
      });

    await runOnce("core");
    await runOnce("all");
    expect(seenToolCounts.core).toBe(26);
    expect((seenToolCounts.all ?? 0) > 26).toBe(true);
  });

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
        toolMode: "core",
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
            provider: "claude",
            scope: "notebook",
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

    const loaded = loadPersistedAgentBundleSync(root, "old.nimbo.ts");
    expect(loaded).not.toBeNull();
    expect(loaded?.state.turns).toHaveLength(1);
    expect(loaded?.state.turns[0]?.prompt).not.toContain(SECRET);
    expect(loaded?.checkpoints.size).toBe(1);
    expect(loaded?.checkpoints.get("ag_1")?.beforeCells[0]?.source).not.toContain(SECRET);
    expect(loaded?.checkpoints.get("ag_1")?.afterStamps?.c_aaaaaa?.hash).toBe("abc123");

    await movePersistedAgentState(root, "old.nimbo.ts", "renamed.nimbo.ts");
    expect(loadPersistedAgentBundleSync(root, "old.nimbo.ts")).toBeNull();
    expect(loadPersistedAgentBundleSync(root, "renamed.nimbo.ts")?.checkpoints.size).toBe(1);
  });
});
