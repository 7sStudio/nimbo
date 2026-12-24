import { textHash } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import type { CellChange, CellSnapshot } from "../notebook/session/changes.js";
import { createTurnJournal } from "./journal.js";

const cell = (id: string, source: string): CellSnapshot => ({
  id,
  type: "server",
  source,
  meta: {},
});
const agent = { client: "mcp", agent: "claude" } as const;
const user = { client: "ui" } as const;
const change = (
  editor: CellChange["editor"],
  id: string,
  before: string | null,
  after: string | null,
): CellChange => ({
  editor,
  cell: id,
  before: before === null ? null : cell(id, before),
  after: after === null ? null : cell(id, after),
});

describe("the journal of an agent's turn", () => {
  it("holds the agent's changes and none of the user's", () => {
    const journal = createTurnJournal([cell("c_00000a", "a"), cell("c_00000b", "b")], false);
    journal.record(change(agent, "c_00000a", "a", "agent"));
    journal.record(change(user, "c_00000b", "b", "hours of work"));
    journal.record(change(user, "c_00000c", null, "a cell of the user"));
    expect(journal.checkpoint()?.changedCells).toEqual(["c_00000a"]);
  });

  it("goes back to what the user wrote between two edits of the agent", () => {
    const journal = createTurnJournal([cell("c_00000a", "a")], false);
    journal.record(change(agent, "c_00000a", "a", "one"));
    journal.record(change(user, "c_00000a", "one", "mine"));
    journal.record(change(agent, "c_00000a", "mine", "two"));
    expect(journal.checkpoint()?.checkpoint.beforeCells[0]?.source).toBe("mine");
  });

  it("forgets what the agent put back, and brings back a cell of the user it deleted", () => {
    const journal = createTurnJournal([cell("c_00000a", "a")], false);
    journal.record(change(agent, "c_00000a", "a", "x"));
    journal.record(change(agent, "c_00000a", "x", "a"));
    expect(journal.checkpoint()).toBeUndefined();
    journal.record({ ...change(agent, "c_00000n", "new", null), previous: "c_00000a" });
    const made = journal.checkpoint()?.checkpoint;
    expect(made?.deletedIds).toEqual(["c_00000n"]);
    expect(made?.beforeCells.map((each) => each.source)).toEqual(["a", "new"]);
  });

  it("takes an edit of the file for the agent's only when it may write files", () => {
    for (const writes of [true, false]) {
      const journal = createTurnJournal([cell("c_00000a", "a")], writes);
      journal.record(change({ client: "file" }, "c_00000a", "a", "z"));
      expect(journal.checkpoint() !== undefined).toBe(writes);
    }
  });

  it("follows a change of its own the user undoes meanwhile, and what the agent does after it", () => {
    const journal = createTurnJournal([cell("c_000001", "a\nb")], false);
    journal.record(change(agent, "c_000001", "a\nb", "A\nB"));
    journal.follow("c_000001", "A\nB", "a\nB");
    journal.record(change(user, "c_000001", "A\nB", "a\nB"));
    expect(journal.checkpoint()?.checkpoint.afterStamps).toMatchObject({
      c_000001: { hash: textHash("a\nB") },
    });
    journal.record(change(agent, "c_000001", "a\nB", "a\nB\nC"));
    const done = journal.checkpoint()?.checkpoint;
    expect(done?.beforeCells[0]?.source).toBe("a\nb");
    expect(done?.afterStamps?.c_000001?.hash).toBe(textHash("a\nB\nC"));
    journal.follow("c_000009", "x", "y");
    journal.follow("c_000001", "not its text", "y");
    expect(journal.checkpoint()?.checkpoint).toEqual(done);
  });
});
