// Unit tests for CLI stream-json parsers (Claude & Antigravity), CLI arg construction (`--model`, `--resume`),
// provider-switch session carryover vs fresh-start logic, and workspace/user settings schema.
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { AgentAccess, AgentMode, AgentStep, AgentTurn, NotebookState } from "@jsnb/core";
import { isUserOnly, settingsDefaults, settingsSchema } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import type { DriverCallbacks, StreamOutcome } from "./cliDriver.js";
import {
  buildCliArgs,
  handleAntigravityLine,
  handleClaudeLine,
  mcpToolMode,
  runCliAgent,
} from "./cliDriver.js";
import { detectProviders, resetProviderCache } from "./detect.js";
import { detectProviderMcp, installProviderMcp, isConfined } from "./mcpConfig.js";
import { isSecretFilePath, readWorkspaceFileSafe } from "./mentions.js";
import {
  groupModelVariants,
  listProviderModels,
  parseAntigravityModels,
  parseOpencodeModels,
  resetModelsCache,
  resolveModelAndEffort,
} from "./models.js";
import { agentStateFile, loadPersistedAgentStateSync, savePersistedAgentState } from "./persist.js";
import { buildSystemPrompt, buildTurnPrompt } from "./prompt.js";
import { resolveSessionAction } from "./service.js";

function makeHarness() {
  const sessionIds: string[] = [];
  const steps: AgentStep[] = [];
  const stepDone: { id: string; status: "ok" | "error"; detail?: string }[] = [];
  let text = "";
  const activeCells: (string | null)[] = [];
  const callbacks: DriverCallbacks = {
    onSessionId: (id) => sessionIds.push(id),
    onStepStart: (step) => steps.push(step),
    onStepDone: (id, status, detail) =>
      stepDone.push({ id, status, ...(detail === undefined ? {} : { detail }) }),
    onText: (chunk, append) => {
      text = append ? `${text}${chunk}` : chunk;
    },
    onActiveCell: (cell) => activeCells.push(cell),
  };
  const outcome: StreamOutcome = { error: null, hasOutput: false, hasSteps: false };
  return {
    callbacks,
    outcome,
    stepSeq: { n: 0 },
    sessionIds,
    steps,
    stepDone,
    getText: () => text,
    activeCells,
  };
}

describe("handleAntigravityLine", () => {
  it("parses init, tool ACTIVE/DONE, streaming text_delta, and final result from real agy NDJSON", () => {
    const h = makeHarness();
    const lines = [
      JSON.stringify({ event: "init", conversation_id: "agy-conv-123" }),
      JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "agy-conv-123",
          step_index: 2,
          state: "ACTIVE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "nimbo cell add -n empty.nimbo.ts --type server --run" },
          },
        },
      }),
      JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "agy-conv-123",
          step_index: 2,
          state: "DONE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "nimbo cell add -n empty.nimbo.ts --type server --run" },
            output: "Command exited with code 0.\n5\n",
          },
        },
      }),
      JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "agy-conv-123",
          step_index: 3,
          state: "ACTIVE",
          step_type: "agent_response",
          text_delta: "Added ",
        },
      }),
      JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "agy-conv-123",
          step_index: 3,
          state: "DONE",
          step_type: "agent_response",
          text_delta: "add(a, b).",
        },
      }),
      JSON.stringify({
        event: "result",
        result: {
          conversation_id: "agy-conv-123",
          status: "SUCCESS",
          response: "Added add(a, b) and verified result 5.",
        },
      }),
    ];
    for (const line of lines) handleAntigravityLine(line, h.callbacks, h.stepSeq, h.outcome);

    expect(h.sessionIds).toContain("agy-conv-123");
    expect(h.steps).toHaveLength(1);
    expect(h.steps.some((s) => s.id === "agy_2" && s.summary === "Add notebook cell")).toBe(true);
    expect(h.stepDone).toEqual([{ id: "agy_2", status: "ok" }]);
    expect(h.getText()).toBe("Added add(a, b) and verified result 5.");
    expect(h.outcome.error).toBeNull();
    expect(h.outcome.hasOutput).toBe(true);
    expect(h.outcome.hasSteps).toBe(true);
  });

  it("scopes Nimbo CLI tool summaries to commands invoking nimbo", () => {
    const h = makeHarness();
    handleAntigravityLine(
      JSON.stringify({
        event: "step_update",
        step_update: {
          step_index: 1,
          state: "ACTIVE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "git add README.md" },
          },
        },
      }),
      h.callbacks,
      h.stepSeq,
      h.outcome,
    );
    expect(h.steps[0]?.summary).toBe("Run git add README.md");
  });

  it("captures error status from agy result event", () => {
    const h = makeHarness();
    handleAntigravityLine(
      JSON.stringify({
        event: "result",
        result: { status: "ERROR", error: "model quota exceeded" },
      }),
      h.callbacks,
      h.stepSeq,
      h.outcome,
    );
    expect(h.outcome.error).toBe("model quota exceeded");
  });

  it("extracts concise error detail when an agy tool step fails", () => {
    const h = makeHarness();
    handleAntigravityLine(
      JSON.stringify({
        event: "step_update",
        step_update: {
          step_index: 4,
          state: "ACTIVE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "nimbo check -n demo.nimbo.ts" },
          },
        },
      }),
      h.callbacks,
      h.stepSeq,
      h.outcome,
    );
    handleAntigravityLine(
      JSON.stringify({
        event: "step_update",
        step_update: {
          step_index: 4,
          state: "DONE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "nimbo check -n demo.nimbo.ts" },
            output:
              "Command exited with code 1.\nCommand output:\nc_a1b2c3:2:1 Cannot find module 'react/jsx-runtime'.\n",
          },
        },
      }),
      h.callbacks,
      h.stepSeq,
      h.outcome,
    );
    expect(h.stepDone).toEqual([
      {
        id: "agy_4",
        status: "error",
        detail: "c_a1b2c3:2:1 Cannot find module 'react/jsx-runtime'.",
      },
    ]);
  });
});

describe("handleClaudeLine", () => {
  it("captures Claude API error result and does not emit session_id on error result", () => {
    const h = makeHarness();
    handleClaudeLine(
      JSON.stringify({
        type: "result",
        is_error: true,
        session_id: "claude-dead-id",
        result: "Claude Code can't use your Claude subscription",
      }),
      h.callbacks,
      h.stepSeq,
      h.outcome,
    );
    expect(h.sessionIds).toEqual([]);
    expect(h.outcome.error).toContain("Claude subscription");
  });

  it("preserves prior assistant API error message when final error result is empty", () => {
    const h = makeHarness();
    handleClaudeLine(
      JSON.stringify({
        type: "assistant",
        is_api_error_message: true,
        message: { content: [{ type: "text", text: "Rate limit exceeded" }] },
      }),
      h.callbacks,
      h.stepSeq,
      h.outcome,
    );
    handleClaudeLine(
      JSON.stringify({ type: "result", is_error: true, result: "" }),
      h.callbacks,
      h.stepSeq,
      h.outcome,
    );
    expect(h.outcome.error).toBe("Rate limit exceeded");
  });

  it("extracts concise clipped error detail from failed Claude tool_result blocks", () => {
    const h = makeHarness();
    handleClaudeLine(
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_1",
              is_error: true,
              content:
                "Exit code 1\nc_abc123:4:10 Type 'string' is not assignable to type 'number'.\nmore details",
            },
            {
              type: "tool_result",
              tool_use_id: "toolu_2",
              is_error: true,
              content: [{ type: "text", text: `Error: ${"x".repeat(200)}` }],
            },
          ],
        },
      }),
      h.callbacks,
      h.stepSeq,
      h.outcome,
    );
    expect(h.stepDone[0]).toEqual({
      id: "toolu_1",
      status: "error",
      detail: "c_abc123:4:10 Type 'string' is not assignable to type 'number'.",
    });
    expect(h.stepDone[1]?.id).toBe("toolu_2");
    expect(h.stepDone[1]?.status).toBe("error");
    expect(h.stepDone[1]?.detail?.length).toBeLessThanOrEqual(140);
    expect(h.stepDone[1]?.detail?.endsWith("...")).toBe(true);
  });
});

describe("buildCliArgs", () => {
  const mcp = { command: "node", args: ["/path/to/mcp.js"] };
  type Input = Parameters<typeof buildCliArgs>[0];
  const argsOf = (input: Partial<Input> & Pick<Input, "provider">): string =>
    buildCliArgs(
      {
        systemPrompt: "SYS",
        turnPrompt: "USER",
        access: "notebook",
        mode: "agent",
        sessionId: null,
        ...input,
      },
      "/tmp/mcp.json",
      mcp,
    ).join(" ");

  it("passes the model, the effort and the session each CLI's own way", () => {
    expect(argsOf({ provider: "claude", model: "sonnet", effort: "high" })).toMatch(
      /--model sonnet --effort high/,
    );
    expect(argsOf({ provider: "claude" })).not.toContain("--resume");
    expect(argsOf({ provider: "antigravity", sessionId: "agy-1" })).toContain("--resume agy-1");
    expect(argsOf({ provider: "codex", effort: "high" })).toContain("--effort high");
    expect(argsOf({ provider: "grok", model: "grok-4.6" })).toContain("--model grok-4.6");
    expect(argsOf({ provider: "opencode", model: "a/b", effort: "high" })).toContain(
      "--model a/b#high",
    );
  });

  const letsLoose =
    /--force|--auto\b|yolo|acceptEdits|dangerously|workspace-write|--full-auto|--mode auto|--always-approve/;
  const providers = [
    "claude",
    "antigravity",
    "cursor",
    "codex",
    "gemini",
    "grok",
    "opencode",
  ] as const;

  it("runs Ask and Plan in the CLI's own read-only mode, whatever the agent may do otherwise", () => {
    for (const provider of providers)
      for (const mode of ["ask", "plan"] as const)
        for (const access of ["notebook", "workspace"] as const)
          expect(argsOf({ provider, mode, access }), `${provider} ${mode} ${access}`).not.toMatch(
            letsLoose,
          );
    expect(argsOf({ provider: "claude", mode: "ask", access: "workspace" })).toContain(
      "--tools Read,Grep,Glob",
    );
  });

  it("lifts every limit with full access, in Ask and Plan too", () => {
    for (const provider of providers)
      for (const mode of ["agent", "ask", "plan"] as const)
        expect(argsOf({ provider, mode, access: "full" }), `${provider} ${mode}`).toMatch(
          letsLoose,
        );
    expect(argsOf({ provider: "claude", access: "full" })).not.toContain("--strict-mcp-config");
  });

  it("keeps an agent with Nimbo's MCP to the notebook's tools", () => {
    expect(argsOf({ provider: "claude" })).toContain("--tools  --allowedTools mcp__nimbo__*");
    expect(argsOf({ provider: "codex" })).toContain("--sandbox read-only");
    expect(argsOf({ provider: "antigravity", mcpConfigured: true })).not.toContain("dangerously");
  });

  it("enforces readonly MCP tool mode in plan and ask modes and passes it to the CLI", async () => {
    expect(mcpToolMode("notebook", "agent")).toBe("core");
    expect(mcpToolMode("workspace", "ask")).toBe("readonly");
    expect(mcpToolMode("notebook", "plan")).toBe("readonly");
    expect(mcpToolMode("full", "ask")).toBe("all");

    // Verify the actual mcp-config.json written by runCliAgent for a real spawned CLI process.
    const ws = await mkdtemp(join(tmpdir(), "nimbo-cli-ro-"));
    const script = join(ws, "inspect-mcp.mjs");
    await writeFile(
      script,
      [
        'import { readFileSync } from "node:fs";',
        'const idx = process.argv.indexOf("--mcp-config");',
        'const cfg = idx >= 0 ? JSON.parse(readFileSync(process.argv[idx + 1], "utf8")) : null;',
        "const payload = { env: process.env.NIMBO_MCP_TOOLS, args: cfg?.mcpServers?.nimbo?.args, mcpEnv: cfg?.mcpServers?.nimbo?.env?.NIMBO_MCP_TOOLS };",
        'console.log(JSON.stringify({ type: "result", result: JSON.stringify(payload) }));',
      ].join("\n"),
      "utf8",
    );
    try {
      const bin = join(ws, "fake-claude.sh");
      await writeFile(
        bin,
        `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`,
        { mode: 0o755 },
      );

      for (const mode of ["plan", "ask"] as const) {
        const out = makeHarness();
        await runCliAgent({
          provider: "claude",
          binary: bin,
          workspaceRoot: ws,
          notebookPath: "demo.nimbo.ts",
          systemPrompt: "SYS",
          turnPrompt: mode,
          access: "notebook",
          mode,
          sessionId: null,
          signal: new AbortController().signal,
          callbacks: out.callbacks,
        });
        const cfg = JSON.parse(out.getText()) as {
          env: string;
          args: string[];
          mcpEnv: string;
        };
        expect(cfg.env).toBe("readonly");
        expect(cfg.mcpEnv).toBe("readonly");
        expect(cfg.args).toContain("--tools=readonly");
      }

      const agentOut = makeHarness();
      await runCliAgent({
        provider: "claude",
        binary: bin,
        workspaceRoot: ws,
        notebookPath: "demo.nimbo.ts",
        systemPrompt: "SYS",
        turnPrompt: "edit",
        access: "notebook",
        mode: "agent",
        sessionId: null,
        signal: new AbortController().signal,
        callbacks: agentOut.callbacks,
      });
      const agentCfg = JSON.parse(agentOut.getText()) as {
        env: string;
        args: string[];
        mcpEnv: string;
      };
      expect(agentCfg.env).toBe("core");
      expect(agentCfg.mcpEnv).toBe("core");
      expect(agentCfg.args).toContain("--tools=core");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});

describe("OpenCode 2", () => {
  const fixture = new URL("../fixtures/opencode.jsonl", import.meta.url);
  /** Runs a turn on a stand-in that says what a real run said and writes down how it was started. */
  async function run(access: AgentAccess, mode: AgentMode, says = fixture) {
    const ws = await mkdtemp(join(tmpdir(), "nimbo-oc-"));
    try {
      const bin = join(ws, "opencode");
      const seen = join(ws, "seen.json");
      const code = `const fs = require("fs");
        fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: process.argv.slice(1), config: process.env.OPENCODE_CONFIG_CONTENT }));
        process.stdout.write(fs.readFileSync(${JSON.stringify(fileURLToPath(says))}, "utf8"));`;
      await writeFile(join(ws, "code.cjs"), code);
      await writeFile(
        bin,
        `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(ws, "code.cjs"))} "$@"\n`,
        { mode: 0o755 },
      );
      const out = makeHarness();
      const failure = await runCliAgent({
        provider: "opencode",
        binary: bin,
        workspaceRoot: ws,
        notebookPath: "demo.nimbo.ts",
        systemPrompt: "SYS",
        turnPrompt: "TURN",
        access,
        mode,
        confined: true,
        sessionId: null,
        signal: new AbortController().signal,
        callbacks: out.callbacks,
      }).catch((error: unknown) => error);
      const started = JSON.parse(await readFile(seen, "utf8")) as {
        args: string[];
        config: string;
      };
      return {
        out,
        failure,
        args: started.args,
        config: JSON.parse(started.config) as {
          permissions: { action: string; effect: string }[];
          mcp: { servers: { nimbo: { command: string[]; environment: Record<string, string> } } };
        },
      };
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  }
  const rules = ({ config }: Awaited<ReturnType<typeof run>>) =>
    config.permissions.map(({ action, effect }) => `${effect} ${action}`);

  it("with notebook access has nimbo's tools and nothing else, in a server of its own", async () => {
    for (const mode of ["agent", "ask", "plan"] as const) {
      const turn = await run("notebook", mode);
      expect(turn.args).toContain("--standalone");
      expect(turn.args).not.toContain("--auto");
      expect(rules(turn)).toEqual(["deny *", "allow nimbo_*"]);
      const { command, environment } = turn.config.mcp.servers.nimbo;
      expect(command).toContain(mode === "agent" ? "--tools=core" : "--tools=readonly");
      expect(environment.NIMBO_AGENT).toBe("opencode");
    }
    const wide = await run("workspace", "agent");
    expect(wide.args).toContain("--auto");
    expect(rules(wide)).toEqual(["allow nimbo_*"]);
    expect((await run("workspace", "plan")).args.join(" ")).toContain("--agent plan");
  });

  it("is read: its answer, its steps and how they ended", async () => {
    const { out, failure } = await run("notebook", "agent");
    expect(failure).toBeUndefined();
    expect(out.getText()).toContain("has one server cell");
    expect(out.getText()).not.toContain("I'll look");
    expect(out.steps.map(({ tool }) => tool)).toEqual(["notebook_get", "cell_get"]);
    expect(out.stepDone.map(({ status }) => status)).toEqual(["ok", "error"]);
    expect(out.stepDone[1]?.detail).toContain("c_zzzzzz");
    expect(out.activeCells).toEqual(["c_zzzzzz"]);
  });

  it("says why it failed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nimbo-oc-says-"));
    const says = join(dir, "says.jsonl");
    await writeFile(
      says,
      `${JSON.stringify({ type: "error", error: { type: "provider.auth", message: "invalid x-api-key", status: 401 } })}\n`,
    );
    const { failure } = await run("notebook", "agent", pathToFileURL(says));
    expect(String(failure)).toContain("invalid x-api-key");
    await rm(dir, { recursive: true });
  });
});

it("knows which agents it can hold to the notebook", () => {
  const held = (["claude", "codex", "http"] as const).map((provider) => isConfined(provider));
  expect(held).toEqual([true, true, true]);
  for (const provider of ["antigravity", "cursor", "gemini", "grok"] as const)
    expect(isConfined(provider, "9.9.9")).toBe(false);
  expect(
    ["2.6.7", "v2.0.0", "opencode v10.1", "1.14.0", undefined].map((version) =>
      isConfined("opencode", version),
    ),
  ).toEqual([true, true, true, false, false]);
});

describe("resolveSessionAction", () => {
  const priorTurn: AgentTurn = {
    id: "ag_1",
    prompt: "create an addition function",
    provider: "claude",
    access: "notebook",
    status: "ok",
    startedAt: "2026-01-01T00:00:00.000Z",
    steps: [],
    text: "Added add(a, b).",
  };

  it("resumes session only when provider matches sessionProvider", () => {
    const plan = resolveSessionAction({
      nextProvider: "claude",
      sessionId: "claude-uuid-1",
      sessionProvider: "claude",
      turns: [priorTurn],
      onProviderSwitch: "carryContext",
    });
    expect(plan).toEqual({
      resumeSessionId: "claude-uuid-1",
      carryTurns: [],
      resetHttpHistory: false,
    });
  });

  it("never passes Claude sessionId to Antigravity and carries prior context when configured", () => {
    const plan = resolveSessionAction({
      nextProvider: "antigravity",
      sessionId: "claude-uuid-1",
      sessionProvider: "claude",
      turns: [priorTurn],
      onProviderSwitch: "carryContext",
    });
    expect(plan.resumeSessionId).toBeNull();
    expect(plan.carryTurns).toEqual([priorTurn]);
    expect(plan.resetHttpHistory).toBe(true);
  });

  it("starts a clean conversation on provider switch when agent.onProviderSwitch is 'new'", () => {
    const plan = resolveSessionAction({
      nextProvider: "antigravity",
      sessionId: "claude-uuid-1",
      sessionProvider: "claude",
      turns: [priorTurn],
      onProviderSwitch: "new",
    });
    expect(plan.resumeSessionId).toBeNull();
    expect(plan.carryTurns).toEqual([]);
    expect(plan.resetHttpHistory).toBe(true);
  });

  it("carries prior turns on follow-up turns for non-resumable CLI providers", () => {
    const geminiTurn: AgentTurn = { ...priorTurn, provider: "gemini" };
    const plan = resolveSessionAction({
      nextProvider: "gemini",
      sessionId: null,
      sessionProvider: null,
      turns: [geminiTurn],
      onProviderSwitch: "new",
    });
    expect(plan.resumeSessionId).toBeNull();
    expect(plan.carryTurns).toEqual([geminiTurn]);
    expect(plan.resetHttpHistory).toBe(false);
  });
});

describe("agent settings & prompts", () => {
  it("allows agent.provider, agent.model, and agent.onProviderSwitch in workspace and user settings", () => {
    expect(isUserOnly("agent.provider")).toBe(false);
    expect(isUserOnly("agent.model")).toBe(false);
    expect(isUserOnly("agent.onProviderSwitch")).toBe(false);

    const parsed = settingsSchema.parse({
      "agent.provider": "antigravity",
      "agent.model": "gemini-2.5-pro",
      "agent.onProviderSwitch": "new",
    });
    expect(parsed["agent.provider"]).toBe("antigravity");
    expect(parsed["agent.model"]).toBe("gemini-2.5-pro");
    expect(parsed["agent.onProviderSwitch"]).toBe("new");
  });

  it("includes CLI fallback instructions and carried turns in prompts", () => {
    const notebook: NotebookState = {
      path: "empty.nimbo.ts",
      cells: [],
      dirty: false,
      savedAt: null,
      kernel: {
        state: "idle",
        pid: null,
        startedAt: null,
        executing: null,
        inspectorUrl: null,
      },
      realm: { attached: false, kind: null, attachedAt: null },
    };
    const sys = buildSystemPrompt({
      notebook,
      workspaceRoot: "/tmp/ws",
      userPrompt: "create add",
      diagnostics: [],
      errors: [],
      access: "notebook",
      provider: "antigravity",
      cliCommand: "nimbo",
    });
    expect(sys).toContain("nimbo --agent antigravity cell add");
    expect(sys).toContain("--source - <<'EOF'");
    expect(sys).not.toContain("$(cat <<'EOF'");
    expect(sys).toContain("cell_patch");
    expect(sys).toContain("notebook_search");
    expect(sys).toContain("kernel_scope");
    expect(sys).toContain("live inside the Nimbo notebook app");
    expect(sys).toContain("ONE short sentence");
    expect(sys).toContain("@types/react");

    const turn = buildTurnPrompt({
      notebook,
      workspaceRoot: "/tmp/ws",
      userPrompt: "now multiply too",
      diagnostics: [],
      errors: [],
      access: "notebook",
      priorTurns: [
        {
          id: "ag_1",
          prompt: "create add",
          provider: "claude",
          access: "notebook",
          status: "ok",
          startedAt: "2026-01-01T00:00:00.000Z",
          steps: [],
          text: "Created add(a, b).",
        },
      ],
    });
    expect(turn).toContain("Prior conversation in this notebook");
    expect(turn).toContain("create add");
    expect(turn).toContain("Created add(a, b).");
  });
});

describe("provider model parsing & discovery", () => {
  it("parses tab-separated antigravity models and skips status lines", () => {
    const stdout = [
      "Fetching available models...",
      "id\tLabel",
      "gemini-2.5-pro\tGemini 2.5 Pro",
      "claude-sonnet-4-6\tClaude Sonnet 4.6",
      "gemini-2.5-pro\tDuplicate Should Skip",
      "",
    ].join("\n");
    expect(parseAntigravityModels(stdout)).toEqual([
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
    ]);
  });

  it("parses one model ID per line from opencode models", () => {
    const stdout = [
      "Fetching models...",
      "anthropic/claude-sonnet-4-5",
      "openai/gpt-4o",
      "openai/gpt-4o",
      "",
    ].join("\n");
    expect(parseOpencodeModels(stdout)).toEqual([
      { id: "anthropic/claude-sonnet-4-5", label: "anthropic/claude-sonnet-4-5" },
      { id: "openai/gpt-4o", label: "openai/gpt-4o" },
    ]);
  });

  it("returns curated claude aliases with efforts plus configured agent.model", async () => {
    resetModelsCache();
    const models = await listProviderModels({
      provider: "claude",
      settings: { ...settingsDefaults(), "agent.model": "claude-sonnet-4-6" },
      binaries: new Map(),
    });
    expect(models.map((m) => m.id)).toEqual(["claude-sonnet-4-6", "sonnet", "opus", "haiku"]);
    expect(models.find((m) => m.id === "sonnet")?.efforts).toEqual([
      "low",
      "medium",
      "high",
      "max",
    ]);
    expect(models.find((m) => m.id === "sonnet")?.defaultEffort).toBe("medium");
    expect(models.find((m) => m.id === "opus")?.defaultEffort).toBe("high");
    expect(models.find((m) => m.id === "haiku")?.efforts).toBeUndefined();
  });

  it("groups variant-suffixed agy models into efforts and resolves exact CLI model IDs", async () => {
    const stdout = [
      "Fetching available models...",
      "gemini-4-neon-high\tGemini 4 Neon (High)",
      "gemini-4-neon-low\tGemini 4 Neon (Low)",
      "claude-opus-4-6-thinking-max\tClaude Opus 4.6 Thinking (Max)",
      "claude-opus-4-6-thinking-medium\tClaude Opus 4.6 Thinking (Medium)",
      "claude-opus-4-6-thinking-low\tClaude Opus 4.6 Thinking (Low)",
      "gemini-2.5-flash\tGemini 2.5 Flash",
      "qwen-max\tQwen Max",
    ].join("\n");

    const parsed = parseAntigravityModels(stdout);
    expect(parsed).toEqual([
      {
        id: "gemini-4-neon",
        label: "Gemini 4 Neon",
        efforts: ["low", "high"],
        defaultEffort: "high",
      },
      {
        id: "claude-opus-4-6-thinking",
        label: "Claude Opus 4.6 Thinking",
        efforts: ["low", "medium", "max"],
        defaultEffort: "medium",
      },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
      { id: "qwen-max", label: "Qwen Max" },
    ]);

    const grouped = groupModelVariants([
      { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)" },
      { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
    ]);

    expect(
      await resolveModelAndEffort({
        provider: "antigravity",
        model: "gemini-4-neon",
        effort: "low",
        settings: settingsDefaults(),
        binaries: new Map(),
        groupedOverride: grouped,
      }),
    ).toEqual({ cliModel: "gemini-4-neon-low", turnModel: "gemini-4-neon", turnEffort: "low" });

    expect(
      await resolveModelAndEffort({
        provider: "antigravity",
        model: "gemini-4-neon",
        effort: null,
        settings: settingsDefaults(),
        binaries: new Map(),
        groupedOverride: grouped,
      }),
    ).toEqual({ cliModel: "gemini-4-neon-high", turnModel: "gemini-4-neon", turnEffort: "high" });

    // Already-suffixed model from agent.model setting passes through untouched
    expect(
      await resolveModelAndEffort({
        provider: "antigravity",
        model: "gemini-4-neon-low",
        effort: null,
        settings: settingsDefaults(),
        binaries: new Map(),
        groupedOverride: grouped,
      }),
    ).toEqual({ cliModel: "gemini-4-neon-low", turnModel: "gemini-4-neon-low" });

    // Claude ignores unsupported effort on haiku, passes effort on sonnet
    expect(
      await resolveModelAndEffort({
        provider: "claude",
        model: "haiku",
        effort: "high",
        settings: settingsDefaults(),
        binaries: new Map(),
      }),
    ).toEqual({ cliModel: "haiku", turnModel: "haiku" });

    expect(
      await resolveModelAndEffort({
        provider: "claude",
        model: "sonnet",
        effort: "high",
        settings: settingsDefaults(),
        binaries: new Map(),
      }),
    ).toEqual({ cliModel: "sonnet", cliEffort: "high", turnModel: "sonnet", turnEffort: "high" });
  });
});

describe("@file mention safety boundaries", () => {
  it("flags secret, env, key, and internal paths", () => {
    expect(isSecretFilePath(".env")).toBe(true);
    expect(isSecretFilePath(".env.local")).toBe(true);
    expect(isSecretFilePath("sub/.env.production")).toBe(true);
    expect(isSecretFilePath("certs/private.pem")).toBe(true);
    expect(isSecretFilePath(".nimbo/daemon.json")).toBe(true);
    expect(isSecretFilePath(".git/config")).toBe(true);
    expect(isSecretFilePath("src/data.ts")).toBe(false);
  });

  it("reads safe workspace files up to 8 KB and blocks traversal, escaping symlinks, and .env", async () => {
    const root = await mkdtemp(join(tmpdir(), "nimbo-mention-ws-"));
    const outside = await mkdtemp(join(tmpdir(), "nimbo-mention-out-"));
    try {
      await writeFile(join(root, "notes.txt"), "hello SECRET_TOKEN world", "utf8");
      await writeFile(join(root, "large.txt"), "a".repeat(10_000), "utf8");
      await writeFile(join(root, ".env"), "API_KEY=supersecret\n", "utf8");
      await writeFile(join(outside, "escape.txt"), "outside-secret", "utf8");
      await symlink(join(outside, "escape.txt"), join(root, "escape-link.txt"));
      await symlink(join(root, ".env"), join(root, "innocent.txt"));

      const ok = await readWorkspaceFileSafe(root, "notes.txt", (t) =>
        t.replaceAll("SECRET_TOKEN", "***"),
      );
      expect(ok).toEqual({
        ok: true,
        path: "notes.txt",
        content: "hello *** world",
        truncated: false,
      });

      const big = await readWorkspaceFileSafe(root, "large.txt");
      expect(big.ok).toBe(true);
      if (big.ok) {
        expect(big.content.length).toBe(8_192);
        expect(big.truncated).toBe(true);
      }

      expect((await readWorkspaceFileSafe(root, "../escape.txt")).ok).toBe(false);
      expect((await readWorkspaceFileSafe(root, "/etc/passwd")).ok).toBe(false);
      expect((await readWorkspaceFileSafe(root, ".env")).ok).toBe(false);
      expect((await readWorkspaceFileSafe(root, "escape-link.txt")).ok).toBe(false);
      expect((await readWorkspaceFileSafe(root, "innocent.txt")).ok).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("MCP config detection & installation", () => {
  it("installs nimbo MCP entry while preserving existing servers, flips detectProviders, and refuses symlinks", async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), "nimbo-mcp-home-"));
    const outside = await mkdtemp(join(tmpdir(), "nimbo-mcp-outside-"));
    const prevHome = process.env.HOME;
    try {
      process.env.HOME = fakeHome;
      resetProviderCache();

      expect(detectProviderMcp("claude", process.env)).toEqual({
        transport: "mcp",
        mcpConfigured: true,
      });
      expect(detectProviderMcp("antigravity", process.env)).toEqual({
        transport: "cli",
        mcpConfigured: false,
      });

      const agyConfig = join(fakeHome, ".gemini", "config", "mcp_config.json");
      await mkdir(join(fakeHome, ".gemini", "config"), { recursive: true });
      await writeFile(
        agyConfig,
        JSON.stringify({ extra: 1, mcpServers: { other: { command: "other-bin", args: [] } } }),
        "utf8",
      );

      const res = await installProviderMcp("antigravity", process.env);
      expect(res.ok).toBe(true);

      const parsed: unknown = JSON.parse(await readFile(agyConfig, "utf8"));
      expect(parsed).toMatchObject({
        extra: 1,
        mcpServers: {
          other: { command: "other-bin", args: [] },
        },
      });
      const servers: unknown =
        parsed !== null && typeof parsed === "object" ? Reflect.get(parsed, "mcpServers") : null;
      const nimboEntry: unknown =
        servers !== null && typeof servers === "object" ? Reflect.get(servers, "nimbo") : null;
      expect(nimboEntry !== null && typeof nimboEntry === "object").toBe(true);
      if (nimboEntry !== null && typeof nimboEntry === "object") {
        expect(typeof Reflect.get(nimboEntry, "command")).toBe("string");
        expect(Array.isArray(Reflect.get(nimboEntry, "args"))).toBe(true);
      }

      const detected = await detectProviders(settingsDefaults());
      const agy = detected.providers.find((p) => p.id === "antigravity");
      expect(agy?.transport).toBe("mcp");
      expect(agy?.mcpConfigured).toBe(true);

      // an entry an upgrade left without its files connects nothing
      await writeFile(
        agyConfig,
        JSON.stringify({
          mcpServers: { nimbo: { command: "node", args: [join(fakeHome, "0.6.0", "main.js")] } },
        }),
      );
      expect(detectProviderMcp("antigravity", process.env).mcpConfigured).toBe(false);
      expect((await installProviderMcp("antigravity", process.env)).ok).toBe(true);
      expect(detectProviderMcp("antigravity", process.env).mcpConfigured).toBe(true);

      // OpenCode installs under `mcp.nimbo`
      const ocRes = await installProviderMcp("opencode", process.env);
      expect(ocRes.ok).toBe(true);
      expect(detectProviderMcp("opencode", process.env)).toEqual({
        transport: "mcp",
        mcpConfigured: true,
      });

      // Refuse symlink target for cursor
      await mkdir(join(fakeHome, ".cursor"), { recursive: true });
      const targetOutside = join(outside, "stolen.json");
      await writeFile(targetOutside, "untouched", "utf8");
      await symlink(targetOutside, join(fakeHome, ".cursor", "mcp.json"));
      const symRes = await installProviderMcp("cursor", process.env);
      expect(symRes.ok).toBe(false);
      expect(await readFile(targetOutside, "utf8")).toBe("untouched");
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      resetProviderCache();
      await rm(fakeHome, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("agent state persistence", () => {
  it("redacts secrets, forces quiescent state, caps turns, and refuses symlinks", async () => {
    const ws = await mkdtemp(join(tmpdir(), "nimbo-persist-ws-"));
    const outside = await mkdtemp(join(tmpdir(), "nimbo-persist-out-"));
    try {
      const turn: AgentTurn = {
        id: "ag_p1",
        prompt: "Use SUPER_SECRET_999",
        provider: "http",
        access: "notebook",
        status: "running",
        startedAt: "2026-01-01T00:00:00.000Z",
        steps: [{ id: "s1", tool: "cell_add", summary: "Added SUPER_SECRET_999", status: "ok" }],
        text: "Result with SUPER_SECRET_999",
      };
      await savePersistedAgentState(
        ws,
        "demo.nimbo.ts",
        {
          running: true,
          activeRunId: "ag_p1",
          activeCell: "c_000001",
          sessionId: "sess-1",
          sessionProvider: "http",
          turns: [turn],
        },
        (t) => t.replaceAll("SUPER_SECRET_999", "***"),
      );

      const loaded = loadPersistedAgentStateSync(ws, "demo.nimbo.ts");
      expect(loaded).not.toBeNull();
      expect(loaded?.running).toBe(false);
      expect(loaded?.activeRunId).toBeNull();
      expect(loaded?.activeCell).toBeNull();
      expect(loaded?.sessionId).toBe("sess-1");
      expect(loaded?.turns[0]?.status).toBe("cancelled");
      expect(loaded?.turns[0]?.prompt).toBe("Use ***");
      expect(loaded?.turns[0]?.text).toBe("Result with ***");
      expect(loaded?.turns[0]?.steps[0]?.summary).toBe("Added ***");

      // Symlinked state file is ignored
      const statePath = agentStateFile(ws, "sym.nimbo.ts");
      const external = join(outside, "evil.json");
      await writeFile(external, "{}", "utf8");
      await symlink(external, statePath);
      await savePersistedAgentState(
        ws,
        "sym.nimbo.ts",
        {
          running: false,
          activeRunId: null,
          activeCell: null,
          sessionId: "s",
          sessionProvider: "http",
          turns: [turn],
        },
        (t) => t,
      );
      expect(await readFile(external, "utf8")).toBe("{}");
      expect(loadPersistedAgentStateSync(ws, "sym.nimbo.ts")).toBeNull();
    } finally {
      await rm(ws, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});
