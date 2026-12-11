// Tests the MCP tool listing: curated core set by default, compact context budget (no outputSchema bloat),
// opt-in "all" mode, and lookup of public vs internal commands.
import { publicCommands } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import { commandOfTool, coreToolCommands, tools } from "./tools.js";

describe("MCP tools curation", () => {
  it("exposes the curated core set by default, omits outputSchema, and stays under 20 KiB", () => {
    const core = tools();
    expect(core.length).toBe(coreToolCommands.size);
    expect(core.length).toBe(26);
    for (const tool of core) {
      expect(tool.outputSchema).toBeUndefined();
      expect(tool.inputSchema).toBeDefined();
    }
    const bytes = Buffer.byteLength(JSON.stringify(core), "utf8");
    expect(bytes).toBeLessThan(20_480);
  });

  it("exposes every public command when set is 'all'", () => {
    const all = tools("all");
    expect(all.length).toBe(publicCommands().length);
    for (const tool of all) expect(tool.outputSchema).toBeUndefined();
  });

  it("resolves public commands by tool name and refuses internal or unknown names", () => {
    expect(commandOfTool("cell_run")?.name).toBe("cell.run");
    expect(commandOfTool("settings_set")?.name).toBe("settings.set");
    expect(commandOfTool("bridge_call")).toBeUndefined();
    expect(commandOfTool("nonexistent_tool")).toBeUndefined();
  });
});
