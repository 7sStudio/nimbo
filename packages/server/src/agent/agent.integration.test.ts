// End-to-end integration test of the live agent service: prompt builder (empty notebook, target cell error stack,
// missing secrets) and a real multi-step OpenAI-compatible HTTP tool-calling loop against a live Nimbo daemon.
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";

import {
  agentAcceptTurn,
  agentModels,
  agentPrompt,
  agentProviders,
  agentReset,
  agentRevertTurn,
  agentState,
  textHash,
} from "@jsnb/core";
import { withWorkspace } from "@jsnb/test-tools/workspace";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startDaemon } from "../fixtures/daemon.js";
import { resetProviderCache } from "./detect.js";
import { resetModelsCache } from "./models.js";
import { buildSystemPrompt, buildTurnPrompt, extractMissingSecrets } from "./prompt.js";

afterEach(() => {
  resetProviderCache();
  resetModelsCache();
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
      access: "notebook",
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
      access: "notebook",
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
      access: "notebook",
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
        expect(turn?.model).toBe("mock-corp-llm");
        expect(turn?.steps.length).toBe(5);
        expect(turn?.missingSecrets).toEqual(["STRIPE_API_KEY"]);
        expect(turn?.text).toContain("42");
        expect(turn?.changedCells?.length).toBeGreaterThanOrEqual(1);

        const { notebook: nb } = await daemon.client.notebook.get({
          notebook: "agent-test.nimbo.ts",
        });
        const added = nb.cells.find((c) => c.source.includes("40 + 2"));
        expect(added).toBeDefined();
        expect(added?.meta.lastEdit?.by).toBe("agent");
        expect(added?.meta.lastEdit?.agent).toBe("mock-corp-llm");
        expect(added?.meta.lastEdit?.client).toBe("mcp");
        expect(added?.meta.lastEdit?.review).toBeDefined();
        expect(added?.status).toBe("ok");

        // Accept turn marks unreviewed agent edits on changedCells as reviewed
        const accepted = await daemon.client.call(agentAcceptTurn, {
          notebook: "agent-test.nimbo.ts",
          runId: started.runId,
        });
        expect(accepted.accepted).toBeGreaterThanOrEqual(1);
        const { notebook: afterAccept } = await daemon.client.notebook.get({
          notebook: "agent-test.nimbo.ts",
        });
        expect(
          afterAccept.cells.find((c) => c.id === added?.id)?.meta.lastEdit?.review,
        ).toBeUndefined();

        // Revert turn deletes the cell added during that turn and marks turn.reverted = true
        const reverted = await daemon.client.call(agentRevertTurn, {
          notebook: "agent-test.nimbo.ts",
          runId: started.runId,
        });
        expect(reverted.reverted).toBeGreaterThanOrEqual(1);
        const { notebook: afterRevert } = await daemon.client.notebook.get({
          notebook: "agent-test.nimbo.ts",
        });
        expect(afterRevert.cells.find((c) => c.id === added?.id)).toBeUndefined();
        const revertedState = await daemon.client.call(agentState, {
          notebook: "agent-test.nimbo.ts",
        });
        expect(revertedState.turns[0]?.reverted).toBe(true);
        expect(
          await daemon.client.call(agentRevertTurn, {
            notebook: "agent-test.nimbo.ts",
            runId: started.runId,
          }),
        ).toMatchObject({ reverted: 0 });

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

  it("discovers HTTP models, honors per-turn model override, hydrates @mentions, and undoes the agent's edits but not the user's", async () => {
    const receivedModels: string[] = [];
    const receivedPrompts: string[] = [];
    let callIdx = 0;
    /** What the user does while the agent works: awaited before the model's last answer. */
    let meanwhile = (): Promise<unknown> => Promise.resolve();

    const mockLlm = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/v1/models") {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            data: [{ id: "corp-fast" }, { id: "corp-smart", display_name: "Corp Smart" }],
          }),
        );
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        callIdx += 1;
        const bodyText = Buffer.concat(chunks).toString("utf8");
        const prop = (obj: object, key: string): unknown => Reflect.get(obj, key);
        const parsed: unknown = JSON.parse(bodyText);
        if (parsed !== null && typeof parsed === "object") {
          const model = prop(parsed, "model");
          if (typeof model === "string") receivedModels.push(model);
          const messages = prop(parsed, "messages");
          if (Array.isArray(messages)) {
            const lastMsg: unknown = messages.at(-1);
            if (lastMsg !== null && typeof lastMsg === "object") {
              const content = prop(lastMsg, "content");
              if (typeof content === "string") receivedPrompts.push(content);
            }
          }
        }
        res.setHeader("content-type", "application/json");
        if (callIdx === 1) {
          // Edit cell 1 and delete cell 2
          const ids = [...bodyText.matchAll(/id=(c_[a-z0-9]+)/gu)].map((m) => m[1] ?? "");
          const uniqueIds = [...new Set(ids)];
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                      {
                        id: "tc_edit",
                        type: "function",
                        function: {
                          name: "cell_update",
                          arguments: JSON.stringify({
                            notebook: "mentions-test.nimbo.ts",
                            cell: uniqueIds[0],
                            source: "const revenue = 999;\nrevenue;\n// checked",
                          }),
                        },
                      },
                      {
                        id: "tc_del",
                        type: "function",
                        function: {
                          name: "cell_delete",
                          arguments: JSON.stringify({
                            notebook: "mentions-test.nimbo.ts",
                            cell: uniqueIds[1],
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
        const answer = JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Done." } }],
        });
        void meanwhile().then(() => res.end(answer));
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
        await writeFile(ws.path("data.csv"), "item,price\napple,3\n", "utf8");
        await writeFile(ws.path(".env"), "TOP_SECRET=do_not_leak_value\n", "utf8");

        const daemon = await startDaemon(ws);
        await daemon.client.settings.set({
          key: "agent.http.baseUrl",
          value: `http://127.0.0.1:${String(port)}/v1`,
          scope: "user",
        });
        await daemon.client.settings.set({
          key: "agent.http.model",
          value: "default-http-model",
          scope: "user",
        });

        const modelsRes = await daemon.client.call(agentModels, { provider: "http" });
        expect(modelsRes.models).toEqual([
          { id: "corp-fast", label: "corp-fast" },
          { id: "corp-smart", label: "Corp Smart" },
        ]);

        await daemon.client.notebook.create({ path: "mentions-test.nimbo.ts" });
        const { cell: c1 } = await daemon.client.cell.add({
          notebook: "mentions-test.nimbo.ts",
          type: "server",
          source: "const revenue = 123;\nrevenue;",
          run: true,
        });
        const { cell: c2 } = await daemon.client.cell.add({
          notebook: "mentions-test.nimbo.ts",
          type: "server",
          source: "const helper = 'keep me';",
        });
        const { cell: mine } = await daemon.client.cell.add({
          notebook: "mentions-test.nimbo.ts",
          type: "server",
          source: "const mine = 1;",
        });
        meanwhile = async () => {
          await daemon.client.cell.update({
            notebook: "mentions-test.nimbo.ts",
            cell: mine.id,
            source: "const mine = 2;",
          });
          await daemon.client.cell.add({
            notebook: "mentions-test.nimbo.ts",
            type: "markdown",
            source: "written while the agent worked",
          });
        };

        const started = await daemon.client.call(agentPrompt, {
          notebook: "mentions-test.nimbo.ts",
          prompt: "Inspect mentions and update",
          provider: "http",
          model: "corp-smart",
          mentions: [
            { kind: "cell", cell: c1.id },
            { kind: "variable", name: "revenue" },
            { kind: "file", path: "data.csv" },
            { kind: "file", path: ".env" },
          ],
        });

        let finalState = await daemon.client.call(agentState, {
          notebook: "mentions-test.nimbo.ts",
        });
        const deadline = Date.now() + 15_000;
        while (finalState.running && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 50));
          finalState = await daemon.client.call(agentState, { notebook: "mentions-test.nimbo.ts" });
        }

        expect(receivedModels[0]).toBe("corp-smart");
        const firstPrompt = receivedPrompts[0] ?? "";
        expect(firstPrompt).toContain(`@cell ${c1.id}`);
        expect(firstPrompt).toContain("const revenue = 123;");
        expect(firstPrompt).toContain("@variable revenue");
        expect(firstPrompt).toContain("123");
        expect(firstPrompt).toContain("@file data.csv");
        expect(firstPrompt).toContain("apple,3");
        expect(firstPrompt).not.toContain("do_not_leak_value");
        expect(firstPrompt).toContain("reading secret or environment files is not allowed");

        const turn = finalState.turns[0];
        expect(turn?.model).toBe("corp-smart");
        expect(turn?.changedCells).toContain(c1.id);
        expect(turn?.changedCells).toContain(c2.id);
        expect(turn?.changedCells).toHaveLength(2);

        // one change of c1 undone by hand, the turn can still be undone whole
        const { cell: partly } = await daemon.client.cell.reviewChange({
          notebook: "mentions-test.nimbo.ts",
          cell: c1.id,
          line: 3,
          decision: "undo",
        });
        expect(partly.source).toBe("const revenue = 999;\nrevenue;");

        // Revert restores c1's original source AND re-adds deleted c2!
        const rev = await daemon.client.call(agentRevertTurn, {
          notebook: "mentions-test.nimbo.ts",
          runId: started.runId,
        });
        expect(rev.reverted).toBe(2);
        const { notebook: nbAfter } = await daemon.client.notebook.get({
          notebook: "mentions-test.nimbo.ts",
        });
        expect(nbAfter.cells.find((c) => c.id === c1.id)?.source).toBe(
          "const revenue = 123;\nrevenue;",
        );
        expect(nbAfter.cells.find((c) => c.id === c2.id)?.source).toBe("const helper = 'keep me';");
        const sources = nbAfter.cells.map((c) => c.source);
        expect(sources).toContain("const mine = 2;");
        expect(sources).toContain("written while the agent worked");
      });
    } finally {
      await new Promise<void>((resolve) => {
        mockLlm.close(() => {
          resolve();
        });
      });
    }
  });

  it("ignores stale aborted turn settlement after reset so a new turn is never clobbered", async () => {
    let reqCount = 0;
    const pendingRes: (() => void)[] = [];

    const mockLlm = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        reqCount += 1;
        res.setHeader("content-type", "application/json");
        if (reqCount === 1) {
          // Hold Turn A open until reset + Turn B start
          pendingRes.push(() => {
            if (!res.writableEnded) {
              res.end(
                JSON.stringify({
                  choices: [{ message: { role: "assistant", content: "stale turn A" } }],
                }),
              );
            }
          });
          return;
        }
        // Hold Turn B briefly so Turn A settles first
        setTimeout(() => {
          res.end(
            JSON.stringify({
              choices: [{ message: { role: "assistant", content: "fresh turn B succeeded" } }],
            }),
          );
        }, 120);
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
        await daemon.client.notebook.create({ path: "race-test.nimbo.ts" });

        // Start Turn A, reset while in-flight, immediately start Turn B
        await daemon.client.call(agentPrompt, {
          notebook: "race-test.nimbo.ts",
          prompt: "Turn A",
          provider: "http",
        });
        // the first request is A's: a reset that came before it would leave B's in its place, held for good
        await vi.waitFor(() => {
          expect(pendingRes).toHaveLength(1);
        });
        await daemon.client.call(agentReset, { notebook: "race-test.nimbo.ts" });
        const turnB = await daemon.client.call(agentPrompt, {
          notebook: "race-test.nimbo.ts",
          prompt: "Turn B",
          provider: "http",
        });

        // Release Turn A if still open
        for (const release of pendingRes) release();

        // Turn B must remain running right after reset/abort and finish cleanly with status ok
        let st = await daemon.client.call(agentState, { notebook: "race-test.nimbo.ts" });
        expect(st.activeRunId === turnB.runId || !st.running).toBe(true);
        const deadline = Date.now() + 10_000;
        while (st.running && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 30));
          st = await daemon.client.call(agentState, { notebook: "race-test.nimbo.ts" });
        }

        expect(st.running).toBe(false);
        expect(st.turns).toHaveLength(1);
        expect(st.turns[0]?.id).toBe(turnB.runId);
        expect(st.turns[0]?.status).toBe("ok");
        expect(st.turns[0]?.text).toBe("fresh turn B succeeded");
      });
    } finally {
      for (const release of pendingRes) release();
      await new Promise<void>((resolve) => {
        mockLlm.close(() => {
          resolve();
        });
      });
    }
  });

  it("persists agent chat turns across a daemon restart and clears them on agent.reset", async () => {
    const mockLlm = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "Persisted reply across restart.",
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
        const daemon1 = await startDaemon(ws);
        await daemon1.client.settings.set({
          key: "agent.http.baseUrl",
          value: `http://127.0.0.1:${String(port)}/v1`,
          scope: "user",
        });
        await daemon1.client.notebook.create({ path: "persist-test.nimbo.ts" });

        const started = await daemon1.client.call(agentPrompt, {
          notebook: "persist-test.nimbo.ts",
          prompt: "Remember this turn",
          provider: "http",
        });

        let st1 = await daemon1.client.call(agentState, { notebook: "persist-test.nimbo.ts" });
        const deadline = Date.now() + 10_000;
        while (st1.running && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 30));
          st1 = await daemon1.client.call(agentState, { notebook: "persist-test.nimbo.ts" });
        }
        expect(st1.turns).toHaveLength(1);
        expect(st1.turns[0]?.id).toBe(started.runId);
        await daemon1.stop();

        // Start a brand-new daemon against the same workspace and verify turns hydrate immediately
        const daemon2 = await startDaemon(ws);
        const st2 = await daemon2.client.call(agentState, { notebook: "persist-test.nimbo.ts" });
        expect(st2.running).toBe(false);
        expect(st2.turns).toHaveLength(1);
        expect(st2.turns[0]?.id).toBe(started.runId);
        expect(st2.turns[0]?.prompt).toBe("Remember this turn");
        expect(st2.turns[0]?.text).toBe("Persisted reply across restart.");
        expect(st2.sessionProvider).toBe("http");

        // Reset deletes persisted state so a subsequent restart starts clean
        await daemon2.client.call(agentReset, { notebook: "persist-test.nimbo.ts" });
        await daemon2.stop();

        const daemon3 = await startDaemon(ws);
        const st3 = await daemon3.client.call(agentState, { notebook: "persist-test.nimbo.ts" });
        expect(st3.turns).toHaveLength(0);
        await daemon3.stop();
      });
    } finally {
      await new Promise<void>((resolve) => {
        mockLlm.close(() => {
          resolve();
        });
      });
    }
  });

  it("groups variant HTTP models with efforts and resolves selected effort to exact model ID", async () => {
    const receivedModels: string[] = [];
    const mockLlm = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/v1/models") {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            data: [
              { id: "corp-reason-high", display_name: "Corp Reason (High)" },
              { id: "corp-reason-low", display_name: "Corp Reason (Low)" },
              { id: "corp-fast", display_name: "Corp Fast" },
            ],
          }),
        );
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (parsed !== null && typeof parsed === "object") {
          const model: unknown = Reflect.get(parsed, "model");
          if (typeof model === "string") receivedModels.push(model);
        }
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "Done." } }],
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
        await daemon.client.notebook.create({ path: "effort-test.nimbo.ts" });

        const modelsRes = await daemon.client.call(agentModels, { provider: "http" });
        expect(modelsRes.models).toEqual([
          {
            id: "corp-reason",
            label: "Corp Reason",
            efforts: ["low", "high"],
            defaultEffort: "high",
          },
          { id: "corp-fast", label: "Corp Fast" },
        ]);

        await daemon.client.call(agentPrompt, {
          notebook: "effort-test.nimbo.ts",
          prompt: "Check effort routing",
          provider: "http",
          model: "corp-reason",
          effort: "low",
        });

        let st = await daemon.client.call(agentState, { notebook: "effort-test.nimbo.ts" });
        const deadline = Date.now() + 10_000;
        while (st.running && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 30));
          st = await daemon.client.call(agentState, { notebook: "effort-test.nimbo.ts" });
        }

        expect(receivedModels).toEqual(["corp-reason-low"]);
        expect(st.turns[0]?.model).toBe("corp-reason");
        expect(st.turns[0]?.effort).toBe("low");
        await daemon.stop();
      });
    } finally {
      await new Promise<void>((resolve) => {
        mockLlm.close(() => {
          resolve();
        });
      });
    }
  });

  it("threads selection, @errors mention, and read-only plan mode through RPC, prompt, tools, and persisted turn", async () => {
    let seenSystem = "";
    let seenTurn = "";
    let seenTools: string[] = [];

    const mockLlm = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          messages?: { role?: string; content?: string }[];
          tools?: { function?: { name?: string } }[];
        };
        seenSystem = body.messages?.find((m) => m.role === "system")?.content ?? "";
        seenTurn = body.messages?.find((m) => m.role === "user")?.content ?? "";
        seenTools = (body.tools ?? []).map((t) => t.function?.name ?? "");
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "1. Replace the throwing line with a valid return value.",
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
        await daemon.client.notebook.create({ path: "plan-selection.nimbo.ts" });
        const { cell } = await daemon.client.cell.add({
          notebook: "plan-selection.nimbo.ts",
          type: "server",
          source: 'const x = 1;\nthrow new Error("selection boom");',
          run: true,
        });

        await daemon.client.call(agentPrompt, {
          notebook: "plan-selection.nimbo.ts",
          prompt: "Plan how to fix the selected throw",
          provider: "http",
          access: "notebook",
          mode: "plan",
          selection: {
            cell: cell.id,
            startLine: 2,
            endLine: 2,
            startCol: 1,
            endCol: 34,
            text: 'throw new Error("selection boom");',
          },
          mentions: [{ kind: "errors" }],
        });

        const finalState = await vi.waitFor(
          async () => {
            const st = await daemon.client.call(agentState, {
              notebook: "plan-selection.nimbo.ts",
            });
            expect(st.running).toBe(false);
            return st;
          },
          { timeout: 10_000, interval: 25 },
        );

        expect(seenSystem).toContain("OPERATING MODE: PLAN");
        expect(seenSystem).toContain("SELECTION FOCUS");
        expect(seenTurn).toContain("SELECTED CODE RANGE:");
        expect(seenTurn).toContain("Lines: L2");
        expect(seenTurn).toContain('throw new Error("selection boom");');
        expect(seenTurn).toContain("### @errors");
        expect(seenTurn).toContain("selection boom");

        // Even with access: "notebook", plan mode exposes only read-only tools
        expect(seenTools).toContain("notebook_get");
        expect(seenTools).not.toContain("cell_update");
        expect(seenTools).not.toContain("cell_add");
        expect(seenTools).not.toContain("cell_delete");
        expect(seenTools).not.toContain("notebook_run");

        const turn = finalState.turns[0];
        expect(turn?.status).toBe("ok");
        expect(turn?.cell).toBe(cell.id);
        expect(turn?.mode).toBe("plan");
        expect(turn?.selection?.cell).toBe(cell.id);
        expect(turn?.selection?.startLine).toBe(2);
        expect(turn?.mentions).toEqual([{ kind: "errors" }]);
        await daemon.stop();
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
