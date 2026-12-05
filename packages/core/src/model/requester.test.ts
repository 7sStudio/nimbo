// Tests the words a run's requester is said with, and that runs and edits take the same rule for who is an agent.
import { describe, expect, it } from "vitest";

import { actorOf, ClientKind, requesterWords, runByWords } from "./requester.js";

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

describe("actorOf", () => {
  it("makes the page the user, the file external and every other client an agent", () => {
    expect(ClientKind.options.map(actorOf)).toEqual(["user", "agent", "agent", "external"]);
  });
});
