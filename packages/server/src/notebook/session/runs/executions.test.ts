// Execution output cap: runaway output streams are capped with a single truncation notice.
import { describe, expect, it } from "vitest";

import type { SessionContext } from "../context.js";
import type { CellRecord, ExecutionRecord } from "../records.js";
import { addOutput, maxExecutionOutputs } from "./executions.js";

describe("execution output cap", () => {
  it("caps outputs at maxExecutionOutputs and appends one stderr truncation notice", () => {
    const execution: ExecutionRecord = {
      id: "ex_1",
      cell: "c_1",
      status: "running",
      startedAt: "2026-01-01T00:00:00.000Z",
      outputs: [],
      defines: [],
    };
    const record = { id: "c_1", last: execution } as unknown as CellRecord;
    const emitted: unknown[] = [];
    const context = {
      cells: { get: () => record },
      emit: (_type: string, data: unknown) => emitted.push(data),
      settings: () => ({ "outputs.retainFullValue": false }),
    } as unknown as SessionContext;

    for (let i = 0; i < maxExecutionOutputs + 25; i += 1) {
      addOutput(context, execution, { kind: "stream", stream: "stdout", text: `${String(i)}\n` });
    }

    expect(execution.outputs).toHaveLength(maxExecutionOutputs + 1);
    const last = execution.outputs.at(-1);
    expect(last).toMatchObject({ kind: "stream", stream: "stderr" });
    if (last?.kind === "stream") {
      expect(last.text).toContain("output limit reached");
    }
    expect(emitted).toHaveLength(maxExecutionOutputs + 1);
  });
});
