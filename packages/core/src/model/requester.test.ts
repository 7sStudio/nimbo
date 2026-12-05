// Tests the rule for who is an agent, which runs and edits share, the words a run's requester is said with, and the
// agent name made safe to show.
import { describe, expect, it } from "vitest";

import type { Requester } from "./requester.js";
import { actorOf, agentName, agentNameMax, requesterWords, runByWords } from "./requester.js";

describe("actorOf", () => {
  const table: readonly (readonly [Requester, ReturnType<typeof actorOf>])[] = [
    [{ client: "ui" }, "user"],
    [{ client: "ui", agent: "claude-code" }, "user"],
    [{ client: "cli" }, "user"],
    [{ client: "cli", agent: "codex" }, "agent"],
    [{ client: "mcp" }, "agent"],
    [{ client: "mcp", agent: "claude-code" }, "agent"],
    [{ client: "file" }, "external"],
    [{ client: "file", agent: "claude-code" }, "external"],
  ];
  it.each(table)("takes %o for %s", (by, actor) => {
    expect(actorOf(by)).toBe(actor);
  });
});

describe("runByWords", () => {
  it("names the agent and its client", () => {
    expect(runByWords({ client: "mcp", agent: "claude-code" })).toBe("run by claude-code over MCP");
    expect(runByWords({ client: "cli", agent: "codex" })).toBe("run by codex over the CLI");
  });

  it("says the client alone when no agent name was declared", () => {
    expect(runByWords({ client: "mcp" })).toBe("run over MCP");
    expect(runByWords({ client: "cli" })).toBe("run over the CLI");
  });

  it("says nothing of a run asked for at the page, or of one that does not say", () => {
    expect(runByWords({ client: "ui" })).toBeNull();
    expect(runByWords({ client: "ui", agent: "claude-code" })).toBeNull();
    expect(runByWords(undefined)).toBeNull();
  });
});

describe("requesterWords", () => {
  it("is the Activity log's From", () => {
    expect(requesterWords({ client: "ui" })).toBe("you");
    expect(requesterWords({ client: "cli" })).toBe("the CLI");
    expect(requesterWords({ client: "mcp", agent: "claude-code" })).toBe("claude-code over MCP");
    expect(requesterWords({ client: "file" })).toBe("the file");
  });
});

describe("agentName", () => {
  it("keeps a plain name as it is, trimmed", () => {
    expect(agentName("  claude-code ")).toBe("claude-code");
    expect(agentName("Cursor Agent")).toBe("Cursor Agent");
  });

  it("is undefined for nothing, or only spaces and control characters", () => {
    expect(agentName(undefined)).toBeUndefined();
    expect(agentName(null)).toBeUndefined();
    expect(agentName("")).toBeUndefined();
    expect(agentName(" \n\t\u0007 ")).toBeUndefined();
  });

  it("makes one line of a name with newlines, escapes and bidi overrides", () => {
    expect(agentName("evil\nname\r\nhere")).toBe("evil name here");
    expect(agentName("\u001b[31mred\u001b[0m")).toBe("[31mred [0m");
    expect(agentName("a‮b c")).toBe("a b c");
  });

  it("cuts a long name to the cap, by characters", () => {
    expect(agentName("x".repeat(500))).toBe("x".repeat(agentNameMax));
    const emoji = "🤖".repeat(agentNameMax + 5);
    expect(Array.from(agentName(emoji) ?? "")).toHaveLength(agentNameMax);
  });
});
