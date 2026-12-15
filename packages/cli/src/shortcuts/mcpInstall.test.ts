// mcp install agent targets unification and Claude Code entry matching without substring false positives.
import { describe, expect, it } from "vitest";

import { agentIds, agents, entryFor, sameEntry } from "../install/agents.js";
import { claudeEntryMatches } from "./mcpInstall.js";

describe("unified MCP install targets", () => {
  it("includes Antigravity and OpenCode alongside Claude Code, VS Code, Cursor, and Claude Desktop", () => {
    expect(agentIds).toEqual([
      "claude-code",
      "vscode",
      "cursor",
      "claude-desktop",
      "antigravity",
      "opencode",
    ]);

    const found = agents({ HOME: "/Users/dev", PATH: "" }, "darwin");
    const antigravity = found.find((a) => a.id === "antigravity");
    const opencode = found.find((a) => a.id === "opencode");
    expect(antigravity?.file).toBe("/Users/dev/.gemini/config/mcp_config.json");
    expect(opencode?.file).toBe("/Users/dev/.config/opencode/opencode.json");
    expect(opencode?.key).toBe("mcp");

    const launch = { command: "/opt/bin/nimbo", args: ["mcp"] };
    expect(opencode).toBeDefined();
    if (opencode !== undefined) {
      const entry = entryFor(opencode, launch);
      expect(entry).toEqual({
        type: "local",
        command: ["/opt/bin/nimbo", "mcp"],
        enabled: true,
      });
      expect(sameEntry(entry, launch)).toBe(true);
      expect(sameEntry(entry, { command: "/opt/bin/nimbo", args: ["mcp", "--tools=all"] })).toBe(
        false,
      );
    }
  });
});

describe("claudeEntryMatches", () => {
  it("avoids execPath substring false positives and requires exact command + args match", () => {
    const nodeLaunch = { command: "/usr/local/bin/node", args: ["/opt/nimbo/main.js", "mcp"] };
    const differentScript = "nimbo:\n  Command: /usr/local/bin/node\n  Args: /old/other.js mcp\n";
    expect(claudeEntryMatches(differentScript, nodeLaunch)).toBe(false);

    const exactNode = "nimbo:\n  Command: /usr/local/bin/node\n  Args: /opt/nimbo/main.js mcp\n";
    expect(claudeEntryMatches(exactNode, nodeLaunch)).toBe(true);

    const nimboLaunch = { command: "/usr/local/bin/nimbo", args: ["mcp"] };
    const prefixCollision = "nimbo:\n  Command: /usr/local/bin/nimbo-old\n  Args: mcp\n";
    expect(claudeEntryMatches(prefixCollision, nimboLaunch)).toBe(false);

    const exactNimbo = "nimbo:\n  Command: /usr/local/bin/nimbo\n  Args: mcp\n";
    expect(claudeEntryMatches(exactNimbo, nimboLaunch)).toBe(true);
  });
});
