// @vitest-environment node
// Regression guard for the agent store on a real daemon: hydrating agent.providers and agent.state
// must fire once per session / notebook and never re-trigger when setAgentState or cell edits
// replace notebook.mirror.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { SocketDeclaration } from "@jsnb/test-daemon";
import { withDaemon } from "@jsnb/test-daemon";
import { describe, expect, it } from "vitest";
import { nextTick } from "vue";

import { useAgentStore } from "./agent.js";
import { useSettingsStore } from "./settings.js";
import { startPage, whenTrue } from "./fixtures/page.js";

type OpenSocket = NonNullable<SocketDeclaration["openSocket"]>;

function countingSocket(sent: string[]): OpenSocket {
  return (url, events) => {
    const socket = new WebSocket(url);
    socket.addEventListener("open", () => {
      events.open();
    });
    socket.addEventListener("message", (event) => {
      events.message(event.data);
    });
    socket.addEventListener("close", (event) => {
      events.close(event.code);
    });
    return {
      send: (data: string) => {
        sent.push(data);
        socket.send(data);
      },
      close: (code?: number, reason?: string) => {
        socket.close(code, reason);
      },
    };
  };
}

const countMethod = (sent: readonly string[], method: string): number =>
  sent.filter((frame) => frame.includes(`"method":"${method}"`)).length;

/** Flushes Vue reactive watchers and completes real WebSocket RPC round-trips on the page's socket
 * so any accidental reactive RPC loop would have been dispatched before asserting frame counts. */
async function flushAndRoundTrip(
  client: Awaited<ReturnType<typeof startPage>>["client"],
  notebook: string,
): Promise<void> {
  await nextTick();
  await client.notebook.get({ notebook });
  await nextTick();
  await client.workspace.info({});
  await nextTick();
}

describe("the agent store", () => {
  it("hydrates providers and state once without looping when notebook.mirror updates", async () => {
    await withDaemon(async (daemon) => {
      const sent: string[] = [];
      const { store, client } = await startPage(daemon, "agent-loop.nimbo.ts", {
        openSocket: countingSocket(sent),
      });

      const agent = useAgentStore();
      await whenTrue(() => !agent.loadingProviders && agent.providers.length > 0);
      await flushAndRoundTrip(client, "agent-loop.nimbo.ts");

      expect(countMethod(sent, "agent.providers")).toBe(1);
      expect(countMethod(sent, "agent.state")).toBe(1);

      // Mutating mirror directly (setAgentState) or via real cell edits must not re-fire either RPC.
      store.setAgentState({ ...store.mirror.agent, turns: [] });
      await daemon.client.cell.add({
        notebook: "agent-loop.nimbo.ts",
        type: "server",
        source: "const x = [1, 2, 3];",
      });
      await whenTrue(() => store.cellsInOrder.length === 1);
      await flushAndRoundTrip(client, "agent-loop.nimbo.ts");

      expect(countMethod(sent, "agent.providers")).toBe(1);
      expect(countMethod(sent, "agent.state")).toBe(1);
      expect(countMethod(sent, "agent.models")).toBe(0);
    });
  });

  it("caches per-provider models lazily and reacts to live agent settings changes", async () => {
    await withDaemon(async (daemon) => {
      const sent: string[] = [];
      await startPage(daemon, "agent-models.nimbo.ts", {
        openSocket: countingSocket(sent),
      });

      const settings = useSettingsStore();
      await settings.start();
      const agent = useAgentStore();
      await whenTrue(() => !agent.loadingProviders && agent.providers.length > 0);
      expect(countMethod(sent, "agent.models")).toBe(0);

      const first = await agent.loadModels("claude");
      const second = await agent.loadModels("claude");
      expect(second).toEqual(first);
      expect(countMethod(sent, "agent.models")).toBe(1);

      // Selecting a model with curated efforts populates availableEfforts and selectedEffort.
      agent.selectedProvider = "claude";
      agent.selectedModel = "sonnet";
      await whenTrue(() => agent.availableEfforts.length > 0);
      expect(agent.selectedEffort).not.toBeNull();
      agent.setEffort("high");
      expect(agent.selectedEffort).toBe("high");

      // Switching to a model without efforts clears selectedEffort cleanly.
      agent.selectedModel = "haiku";
      await whenTrue(() => agent.availableEfforts.length === 0);
      expect(agent.selectedEffort).toBeNull();

      expect(agent.selectedScope).toBe("notebook");
      settings.onEvent({
        type: "settings.changed",
        notebook: "",
        seq: 99,
        ts: new Date().toISOString(),
        data: { key: "agent.scope", value: "workspace", source: "user", user: "workspace" },
      });
      await whenTrue(() => agent.selectedScope === "workspace");
      expect(countMethod(sent, "agent.providers")).toBe(1);
    });
  });

  it("hydrates persisted agent turns on connect without extra RPC loops", async () => {
    await withDaemon(async (daemon) => {
      const notebook = "agent-persisted.nimbo.ts";
      const info = await daemon.client.workspace.info({});
      const digest = createHash("sha256").update(notebook).digest("hex").slice(0, 16);
      const stateDir = join(info.root, ".nimbo", "state");
      await mkdir(stateDir, { recursive: true });
      await writeFile(
        join(stateDir, `agent-${digest}.json`),
        JSON.stringify({
          running: false,
          activeRunId: null,
          activeCell: null,
          sessionId: "sess_persisted",
          sessionProvider: "claude",
          turns: [
            {
              id: "turn_persisted_1",
              prompt: "hello from before restart",
              provider: "claude",
              scope: "notebook",
              status: "ok",
              startedAt: "2026-01-01T00:00:00.000Z",
              endedAt: "2026-01-01T00:00:01.000Z",
              steps: [],
              text: "restored answer",
            },
          ],
        }),
        "utf8",
      );

      const sent: string[] = [];
      const { client } = await startPage(daemon, notebook, { openSocket: countingSocket(sent) });

      const agent = useAgentStore();
      await whenTrue(
        () =>
          !agent.loadingProviders && agent.providers.length > 0 && agent.state.turns.length === 1,
      );
      await flushAndRoundTrip(client, notebook);

      expect(agent.state.turns[0]?.prompt).toBe("hello from before restart");
      expect(agent.state.turns[0]?.text).toBe("restored answer");
      expect(countMethod(sent, "agent.providers")).toBe(1);
      expect(countMethod(sent, "agent.state")).toBe(1);
      expect(countMethod(sent, "agent.models")).toBe(0);
    });
  });
});
