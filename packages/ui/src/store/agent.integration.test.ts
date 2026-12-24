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

import type { QueuedAgentPrompt } from "./agent.js";
import { useAgentStore } from "./agent.js";
import type { EditorSelection } from "./fold.js";
import { useSettingsStore } from "./settings.js";
import { useUiStore } from "./ui.js";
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

      expect(agent.selectedAccess).toBe("notebook");
      settings.onEvent({
        type: "settings.changed",
        notebook: "",
        seq: 99,
        ts: new Date().toISOString(),
        data: { key: "agent.access", value: "workspace", source: "user", user: "workspace" },
      });
      await whenTrue(() => agent.selectedAccess === "workspace");
      expect(countMethod(sent, "agent.providers")).toBe(1);

      // An HTTP endpoint changed while its models show: they are read again from the new one.
      agent.openPanel();
      agent.selectedProvider = "http";
      const before = countMethod(sent, "agent.models");
      settings.onEvent({
        type: "settings.changed",
        notebook: "",
        seq: 100,
        ts: new Date().toISOString(),
        data: { key: "agent.http.model", value: "other", source: "user", user: "other" },
      });
      await whenTrue(() => agent.modelsByProvider.http !== undefined);
      expect(countMethod(sent, "agent.models")).toBe(before + 1);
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
              access: "notebook",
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

  it("manages selection pinning/dismissal, auto-clears deleted cell selections, mode cycling, and prompt queue semantics", async () => {
    await withDaemon(async (daemon) => {
      const sent: string[] = [];
      const { store } = await startPage(daemon, "agent-selection-queue.nimbo.ts", {
        openSocket: countingSocket(sent),
      });
      const agent = useAgentStore();
      const ui = useUiStore();
      await whenTrue(() => !agent.loadingProviders && agent.providers.length > 0);

      const { cell: added } = await daemon.client.cell.add({
        notebook: "agent-selection-queue.nimbo.ts",
        type: "server",
        source: "const a = 1;\nconst b = 2;",
      });
      await whenTrue(() => store.cellsInOrder.some((c) => c.id === added.id));

      // Mode and access, the access kept in the settings
      expect(agent.selectedMode).toBe("agent");
      expect(agent.cycleMode()).toBe("plan");
      expect(agent.cycleMode()).toBe("ask");
      expect(agent.cycleMode()).toBe("agent");
      agent.setMode("plan");
      expect(agent.selectedMode).toBe("plan");
      await agent.setAccess("full");
      expect(agent.selectedAccess).toBe("full");

      // Selection pinning, dismissal, and inline selection
      const sel: EditorSelection = {
        cell: added.id,
        from: 0,
        to: 12,
        startLine: 1,
        endLine: 1,
        startCol: 1,
        endCol: 13,
        text: "const a = 1;",
      };
      ui.setEditorSelection(sel);
      agent.pinSelection(sel);
      expect(agent.pinnedSelection).toEqual(sel);
      agent.dismissSelection(`${added.id}:0:12`);
      expect(agent.dismissedSelectionKey).toBe(`${added.id}:0:12`);
      expect(agent.pinnedSelection).toBeNull();
      agent.pinSelection(sel);
      expect(agent.dismissedSelectionKey).toBeNull();
      agent.clearPinnedSelection();
      expect(agent.pinnedSelection).toBeNull();

      agent.openInline(added.id, sel);
      expect(agent.inlineCell).toBe(added.id);
      expect(agent.inlineSelection).toEqual(sel);

      // Deleting the referenced cell automatically clears editorSelection, pinnedSelection, and inlineSelection
      agent.pinSelection(sel);
      await daemon.client.cell.delete({
        notebook: "agent-selection-queue.nimbo.ts",
        cell: added.id,
      });
      await whenTrue(() => !store.cellsInOrder.some((c) => c.id === added.id));
      await nextTick();
      expect(ui.editorSelection).toBeNull();
      expect(agent.pinnedSelection).toBeNull();
      expect(agent.inlineCell).toBeNull();
      expect(agent.inlineSelection).toBeNull();

      // Queue management & error preservation vs ok auto-dispatch
      expect(agent.enqueuePrompt({ text: "   " })).toBeNull();
      const q1: QueuedAgentPrompt | null = agent.enqueuePrompt({
        text: "first follow-up",
        mode: "ask",
        mentions: [{ kind: "errors" }],
      });
      const q2 = agent.enqueuePrompt({ text: "second follow-up" });
      expect(q1).not.toBeNull();
      expect(q2).not.toBeNull();
      expect(agent.queuedPrompts.map((q) => q.text)).toEqual([
        "first follow-up",
        "second follow-up",
      ]);

      // On error completion, queue must be preserved intact
      store.setAgentState({
        ...store.mirror.agent,
        running: true,
        activeRunId: "ag_err",
        turns: [
          {
            id: "ag_err",
            prompt: "failing run",
            provider: "claude",
            access: "notebook",
            status: "running",
            startedAt: "2026-01-01T00:00:00.000Z",
            steps: [],
            text: "",
          },
        ],
      });
      await nextTick();
      store.setAgentState({
        ...store.mirror.agent,
        running: false,
        activeRunId: null,
        turns: [
          {
            id: "ag_err",
            prompt: "failing run",
            provider: "claude",
            access: "notebook",
            status: "error",
            startedAt: "2026-01-01T00:00:00.000Z",
            steps: [],
            text: "",
            error: "boom",
          },
        ],
      });
      await nextTick();
      expect(agent.queuedPrompts).toHaveLength(2);

      // Remove and clear queue helpers
      if (q2 !== null) agent.removeQueuedPrompt(q2.id);
      expect(agent.queuedPrompts).toHaveLength(1);

      // On ok completion, head of queue is shifted and dispatched via agent.prompt
      const beforePrompts = countMethod(sent, "agent.prompt");
      store.setAgentState({
        ...store.mirror.agent,
        running: true,
        activeRunId: "ag_ok",
        turns: [
          {
            id: "ag_ok",
            prompt: "good run",
            provider: "claude",
            access: "notebook",
            status: "running",
            startedAt: "2026-01-01T00:00:00.000Z",
            steps: [],
            text: "",
          },
        ],
      });
      await nextTick();
      store.setAgentState({
        ...store.mirror.agent,
        running: false,
        activeRunId: null,
        turns: [
          {
            id: "ag_ok",
            prompt: "good run",
            provider: "claude",
            access: "notebook",
            status: "ok",
            startedAt: "2026-01-01T00:00:00.000Z",
            steps: [],
            text: "done",
          },
        ],
      });
      await whenTrue(
        () => agent.queuedPrompts.length === 0 && countMethod(sent, "agent.prompt") > beforePrompts,
      );
      const dispatchedFrame = sent.findLast((f) => f.includes('"method":"agent.prompt"')) ?? "";
      expect(dispatchedFrame).toContain('"prompt":"first follow-up"');
      expect(dispatchedFrame).toContain('"mode":"ask"');
      expect(dispatchedFrame).toContain('"kind":"errors"');

      // sendNow cancels active run and dispatches once idle
      const q3 = agent.enqueuePrompt({ text: "urgent steering", mode: "plan" });
      expect(q3).not.toBeNull();
      store.setAgentState({
        ...store.mirror.agent,
        running: true,
        activeRunId: "ag_busy",
      });
      await nextTick();
      const beforeCancel = countMethod(sent, "agent.cancel");
      const sendNowPromise = q3 !== null ? agent.sendNow(q3.id) : Promise.resolve(false);
      await whenTrue(() => countMethod(sent, "agent.cancel") > beforeCancel);
      expect(agent.queuedPrompts).toHaveLength(0);
      store.setAgentState({
        ...store.mirror.agent,
        running: false,
        activeRunId: null,
      });
      await sendNowPromise;
      const urgentFrame = sent.findLast((f) => f.includes('"method":"agent.prompt"')) ?? "";
      expect(urgentFrame).toContain('"prompt":"urgent steering"');
      expect(urgentFrame).toContain('"mode":"plan"');

      agent.enqueuePrompt({ text: "clear me" });
      agent.clearQueue();
      expect(agent.queuedPrompts).toHaveLength(0);
    });
  });
});
