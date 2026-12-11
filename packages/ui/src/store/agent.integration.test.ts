// @vitest-environment node
// Regression guard for the agent store on a real daemon: hydrating agent.providers and agent.state
// must fire once per session / notebook and never re-trigger when setAgentState or cell edits
// replace notebook.mirror.
import type { SocketDeclaration } from "@jsnb/test-daemon";
import { withDaemon } from "@jsnb/test-daemon";
import { describe, expect, it } from "vitest";

import { useAgentStore } from "./agent.js";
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

describe("the agent store", () => {
  it("hydrates providers and state once without looping when notebook.mirror updates", async () => {
    await withDaemon(async (daemon) => {
      const sent: string[] = [];
      const { store } = await startPage(daemon, "agent-loop.nimbo.ts", {
        openSocket: countingSocket(sent),
      });

      const agent = useAgentStore();
      await whenTrue(() => !agent.loadingProviders && agent.providers.length > 0);
      // Give any accidental reactive feedback loop time to manifest.
      await new Promise((resolve) => setTimeout(resolve, 250));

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
      await new Promise((resolve) => setTimeout(resolve, 250));

      expect(countMethod(sent, "agent.providers")).toBe(1);
      expect(countMethod(sent, "agent.state")).toBe(1);
    });
  });
});
