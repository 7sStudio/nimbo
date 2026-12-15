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

  it("resolves only core commands in core mode, all public commands in all mode, and refuses internal/unknown names", () => {
    expect(commandOfTool("cell_run")?.name).toBe("cell.run");
    expect(commandOfTool("settings_set")).toBeUndefined();
    expect(commandOfTool("notebook_delete")).toBeUndefined();
    expect(commandOfTool("secrets_set")).toBeUndefined();
    expect(commandOfTool("settings_set", "all")?.name).toBe("settings.set");
    expect(commandOfTool("notebook_delete", "all")?.name).toBe("notebook.delete");
    expect(commandOfTool("bridge_call")).toBeUndefined();
    expect(commandOfTool("bridge_call", "all")).toBeUndefined();
    expect(commandOfTool("nonexistent_tool", "all")).toBeUndefined();
  });
});
