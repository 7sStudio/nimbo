// End-to-end integration test of the live agent service: prompt builder (empty notebook, target cell error stack,
// missing secrets) and a real multi-step OpenAI-compatible HTTP tool-calling loop against a live Nimbo daemon.
import { createServer } from "node:http";

import { agentPrompt, agentProviders, agentReset, agentState, textHash } from "@jsnb/core";
import { withWorkspace } from "@jsnb/test-tools/workspace";
import { afterEach, describe, expect, it } from "vitest";

import { startDaemon } from "../fixtures/daemon.js";
import { resetProviderCache } from "./detect.js";
import { buildSystemPrompt, buildTurnPrompt, extractMissingSecrets } from "./prompt.js";

afterEach(() => {
  resetProviderCache();
});

describe("agent prompt builder", () => {
  it("guides the agent to reuse a single blank starter cell and extracts missing secrets", () => {
    const prompt = buildTurnPrompt({
      notebook: {
        path: "demo.nimbo.ts",
        cells: [
          {
            id: "c_000001",
            type: "server",
            source: "",
            index: 0,
            meta: {},
            status: "idle",
            stale: false,
            lastExecution: null,
          },
        ],
        kernel: {
          state: "idle",
          pid: null,
          startedAt: null,
          executing: null,
          inspectorUrl: null,
        },
        realm: { attached: false, kind: null, attachedAt: null },
        savedAt: "2026-01-01T00:00:00.000Z",
        dirty: false,
        autoRun: { running: null, pending: [] },
      },
      workspaceRoot: "/tmp/ws",
      userPrompt: "Build a dashboard",
      diagnostics: [],
      errors: [],
      scope: "notebook",
    });
    expect(prompt).toContain(`id=c_000001, textHash=${textHash("")}`);
    expect(prompt).toContain("Reuse or replace it cleanly");
    expect(
      extractMissingSecrets(
        "Please add Missing secret: STRIPE_API_KEY and Missing secret: `OPENAI_API_KEY`.",
      ),
    ).toEqual(["STRIPE_API_KEY", "OPENAI_API_KEY"]);
  });

  it("includes exact diagnostics and source-mapped error stack for a target cell", () => {
    const sys = buildSystemPrompt({
      notebook: {
        path: "demo.nimbo.ts",
        cells: [],
        kernel: {
          state: "idle",
          pid: null,
          startedAt: null,
          executing: null,
          inspectorUrl: null,
        },
        realm: { attached: false, kind: null, attachedAt: null },
        savedAt: "2026-01-01T00:00:00.000Z",
        dirty: false,
        autoRun: { running: null, pending: [] },
      },
      workspaceRoot: "/tmp/ws",
      userPrompt: "Fix error",
      diagnostics: [],
      errors: [],
      scope: "notebook",
    });
    expect(sys).toContain("MANDATORY DEBUG LOOP");
    expect(sys).toContain("notebook_diagnostics");
    expect(sys).toContain("notebook_errors");

    const turn = buildTurnPrompt({
      notebook: {
        path: "demo.nimbo.ts",
        cells: [
          {
            id: "c_err001",
            type: "server",
            source: "const x: number = 'oops';\nthrow new Error('boom');",
            index: 0,
            meta: {},
            status: "error",
            stale: false,
            lastExecution: null,
          },
        ],
        kernel: {
          state: "idle",
          pid: null,
          startedAt: null,
          executing: null,
          inspectorUrl: null,
        },
        realm: { attached: false, kind: null, attachedAt: null },
        savedAt: "2026-01-01T00:00:00.000Z",
        dirty: false,
        autoRun: { running: null, pending: [] },
      },
      workspaceRoot: "/tmp/ws",
      userPrompt: "Fix this",
      targetCell: "c_err001",
      diagnostics: [
        {
          cell: "c_err001",
          diagnostics: [
            {
              range: { start: { line: 0, character: 6 }, end: { line: 0, character: 7 } },
              severity: "error",
              code: 2322,
              message: "Type 'string' is not assignable to type 'number'.",
              source: "ts",
            },
          ],
        },
      ],
      errors: [
        {
          cell: "c_err001",
          error: {
            name: "Error",
            message: "boom",
            frames: [{ cell: "c_err001", line: 2, col: 7, fn: "cell" }],
            raw: "Error: boom",
          },
        },
      ],
      scope: "notebook",
    });
    expect(turn).toContain(
      "line 1, col 7 [error]: Type 'string' is not assignable to type 'number'.",
    );
    expect(turn).toContain("Error: boom");
    expect(turn).toContain("at cell (cell c_err001:2:7)");
  });
});

describe("live HTTP agent driver", () => {
  it("runs a multi-step build + debug + fix tool loop live against a real daemon", async () => {
    let round = 0;
    const mockLlm = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        round += 1;
        res.setHeader("content-type", "application/json");
        if (round === 1) {
          // Step 1: read notebook and add a buggy server cell
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                      {
                        id: "tc_1",
                        type: "function",
                        function: {
                          name: "cell_add",
                          arguments: JSON.stringify({
                            notebook: "agent-test.nimbo.ts",
                            type: "server",
                            source: 'throw new Error("broken first draft");',
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          );
          return;
        }
        if (round === 2) {
          // Step 2: run notebook and inspect errors
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                      {
                        id: "tc_2",
                        type: "function",
                        function: {
                          name: "notebook_run",
                          arguments: JSON.stringify({
                            notebook: "agent-test.nimbo.ts",
                            select: "all",
                          }),
                        },
                      },
                      {
                        id: "tc_3",
                        type: "function",
                        function: {
                          name: "notebook_errors",
                          arguments: JSON.stringify({ notebook: "agent-test.nimbo.ts" }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          );
          return;
        }
        if (round === 3) {
          // Parse cell id from previous tool output in conversation messages
          const bodyText = Buffer.concat(chunks).toString("utf8");
          const match = /\\"id\\":\\"(c_[a-z0-9]+)\\"/u.exec(bodyText);
          const cellId = match?.[1] ?? "c_000001";
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                      {
                        id: "tc_4",
                        type: "function",
                        function: {
                          name: "cell_update",
                          arguments: JSON.stringify({
                            notebook: "agent-test.nimbo.ts",
                            cell: cellId,
                            source: "const total = 40 + 2;\ntotal;",
                          }),
                        },
                      },
                      {
                        id: "tc_5",
                        type: "function",
                        function: {
                          name: "notebook_run",
                          arguments: JSON.stringify({
                            notebook: "agent-test.nimbo.ts",
                            select: "all",
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content:
                    "Fixed the cell and verified it outputs 42. Missing secret: STRIPE_API_KEY",
                },
              },
            ],
          }),
        );
      });
    });

    await new Promise<void>((resolve) => {
      mockLlm.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    const addr = mockLlm.address();
    const port = addr !== null && typeof addr === "object" ? addr.port : 0;

    try {
      await withWorkspace(async (ws) => {
        const daemon = await startDaemon(ws);
        await daemon.client.settings.set({
          key: "agent.http.baseUrl",
          value: `http://127.0.0.1:${String(port)}/v1`,
          scope: "user",
        });
        await daemon.client.settings.set({
          key: "agent.http.model",
          value: "mock-corp-llm",
          scope: "user",
        });
        await daemon.client.notebook.create({ path: "agent-test.nimbo.ts" });

        const info = await daemon.client.call(agentProviders, {});
        expect(info.providers.find((p) => p.id === "http")?.available).toBe(true);

        const started = await daemon.client.call(agentPrompt, {
          notebook: "agent-test.nimbo.ts",
          prompt: "Compute 42",
          provider: "http",
        });
        expect(started.provider).toBe("http");

        // Poll agent.state until run finishes
        let finalState = await daemon.client.call(agentState, { notebook: "agent-test.nimbo.ts" });
        const deadline = Date.now() + 15_000;
        while (finalState.running && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 50));
          finalState = await daemon.client.call(agentState, { notebook: "agent-test.nimbo.ts" });
        }

        expect(finalState.running).toBe(false);
        expect(finalState.turns).toHaveLength(1);
        const turn = finalState.turns[0];
        expect(turn?.status).toBe("ok");
        expect(turn?.steps.length).toBe(5);
        expect(turn?.missingSecrets).toEqual(["STRIPE_API_KEY"]);
        expect(turn?.text).toContain("42");

        const { notebook: nb } = await daemon.client.notebook.get({
          notebook: "agent-test.nimbo.ts",
        });
        const added = nb.cells.find((c) => c.source.includes("40 + 2"));
        expect(added).toBeDefined();
        expect(added?.meta.lastEdit?.by).toBe("agent");
        expect(added?.meta.lastEdit?.agent).toBe("mock-corp-llm");
        expect(added?.meta.lastEdit?.client).toBe("mcp");
        expect(added?.status).toBe("ok");

        await daemon.client.call(agentReset, { notebook: "agent-test.nimbo.ts" });
        const afterReset = await daemon.client.call(agentState, {
          notebook: "agent-test.nimbo.ts",
        });
        expect(afterReset.turns).toHaveLength(0);
      });
    } finally {
      await new Promise<void>((resolve) => {
        mockLlm.close(() => {
          resolve();
        });
      });
    }
  });
});
