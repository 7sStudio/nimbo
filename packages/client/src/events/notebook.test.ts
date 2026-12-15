// Notebook subscription hydration: prefers snapshot seq from notebook.get over events.subscribe seq
// so events emitted between the two calls are not re-applied twice.
import type { EventEnvelope, NotebookState } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import type { EventFeed } from "./lifecycle.js";
import { subscribeNotebook } from "./notebook.js";

const sampleState: NotebookState = {
  path: "a.nimbo.ts",
  cells: [],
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

describe("subscribeNotebook snapshot seq", () => {
  it("uses notebook.get seq when present so intervening events are dropped instead of re-applied", async () => {
    let listener: ((params: unknown) => void) | undefined;
    const feed: EventFeed = {
      call: (command) => {
        if (command.name === "events.subscribe") return Promise.resolve({ seq: 5 } as never);
        if (command.name === "notebook.get") {
          // Simulate event seq 6 arriving between events.subscribe (5) and notebook.get (6).
          listener?.({
            notebook: "a.nimbo.ts",
            seq: 6,
            ts: "2026-01-01T00:00:00.000Z",
            type: "notebook.saved",
            data: { savedAt: "2026-01-01T00:00:00.000Z" },
          });
          return Promise.resolve({ notebook: sampleState, seq: 6 } as never);
        }
        return Promise.reject(new Error("unexpected call"));
      },
      status: () => "live",
      closeReason: () => undefined,
      onStatus: () => () => undefined,
      onEvent: (onEvent) => {
        listener = onEvent;
        return () => {
          listener = undefined;
        };
      },
      report: () => undefined,
    };

    const states: number[] = [];
    const events: EventEnvelope[] = [];
    const sub = await subscribeNotebook(feed, {
      notebook: "a.nimbo.ts",
      onState: (_state, seq) => states.push(seq),
      onEvent: (event) => events.push(event),
      onError: () => undefined,
    });

    expect(states).toEqual([6]);
    expect(events).toEqual([]);

    // Next event (seq 7) is delivered normally.
    listener?.({
      notebook: "a.nimbo.ts",
      seq: 7,
      ts: "2026-01-01T00:00:01.000Z",
      type: "notebook.saved",
      data: { savedAt: "2026-01-01T00:00:01.000Z" },
    });
    expect(events.map((e) => e.seq)).toEqual([7]);
    sub.close();
  });
});
