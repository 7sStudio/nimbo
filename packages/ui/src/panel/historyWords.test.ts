// A version in the words of the History view.
import type { HistoryChange, HistoryVersion } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import {
  authorWords,
  byDay,
  cellWords,
  dayOf,
  lineCounts,
  providerOf,
  versionWords,
} from "./historyWords.js";

const change = (name: string, how: HistoryChange["change"] = "edited"): HistoryChange => ({
  cell: "c_000001",
  change: how,
  type: "server",
  name,
  added: 2,
  removed: 1,
});
const version = (more: Partial<HistoryVersion>): HistoryVersion => ({
  id: 1,
  at: "2026-01-02T10:00:00.000Z",
  kind: "edit",
  by: "user",
  previous: null,
  changes: [],
  moved: false,
  latest: false,
  ...more,
});

describe("versionWords", () => {
  it("says what changed, by name when it is one cell", () => {
    const words = (...changes: HistoryChange[]) => versionWords(version({ changes }));
    expect(words(change("total"))).toBe("Edited total");
    expect(words(change("", "added"))).toBe("Added a cell");
    expect(words(change("a", "deleted"), change("b", "deleted"))).toBe("Deleted 2 cells");
    expect(words(change("a", "added"), change("b"))).toBe("Changed 2 cells");
    expect(versionWords(version({ moved: true }))).toBe("Moved cells");
  });

  it("says what an agent was asked, a restore, an undo and the first version", () => {
    const changes = [change("total")];
    expect(
      versionWords(version({ by: "agent", prompt: "\n  add a chart\nof sales", changes })),
    ).toBe("add a chart");
    expect(versionWords(version({ kind: "restore", from: 3, changes }))).toBe("Restored total");
    const back = version({ kind: "restore", from: 3, changes: [change("total", "deleted")] });
    expect(versionWords(back)).toBe("Went back to an earlier version");
    const at = new Date(2026, 0, 2, 9, 5).toISOString();
    expect(versionWords(back, new Map([[3, at]]))).toBe("Went back to 09:05");
    const older = new Date(2025, 11, 30, 9, 5).toISOString();
    expect(versionWords(back, new Map([[3, older]]))).toBe(`Went back to ${dayOf(older)} 09:05`);
    expect(versionWords(version({ kind: "undo", changes }))).toBe("Undid total");
    expect(versionWords(version({ kind: "first", changes }))).toBe("First version");
  });
});

it("names the author, the cells and the lines", () => {
  expect(authorWords({ by: "agent", agent: "codex" })).toBe("codex");
  expect(authorWords({ by: "external" })).toBe("Another program");
  expect(providerOf("claude-code")).toBe("claude");
  expect(providerOf("my-script")).toBeNull();
  const changes = ["a", "b", "", "c", "d", "e"].map((name) => change(name));
  expect(cellWords(changes)).toBe("a, b, c, d and 1 more");
  expect(lineCounts(changes)).toEqual({ added: 12, removed: 6 });
});

it("puts versions under their days, by the page's clock", () => {
  const now = new Date(2026, 2, 10, 0, 30);
  const at = (day: number, hour: number) => new Date(2026, 2, day, hour, 5).toISOString();
  const days = byDay(
    [
      version({ id: 4, at: at(10, 0) }),
      version({ id: 3, at: at(9, 23) }),
      version({ id: 2, at: at(9, 1) }),
      version({ id: 1, at: at(1, 9) }),
    ],
    now,
  );
  expect(days.map((each) => [each.day, each.versions.map((one) => one.id)])).toEqual([
    ["Today", [4]],
    ["Yesterday", [3, 2]],
    [dayOf(at(1, 9), now), [1]],
  ]);
});
