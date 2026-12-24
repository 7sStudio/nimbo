// Tests the MCP tool listing: curated core set by default, compact context budget (no outputSchema bloat),
// read-only core subset ("readonly"), opt-in "all" mode, and lookup of public vs internal commands.
import { coreToolCommands, publicCommands } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import { commandOfTool, tools } from "./tools.js";

describe("MCP tools curation", () => {
  it("exposes the curated core set by default, omits outputSchema, and stays under 20 KiB", () => {
    const core = tools();
    expect(core.length).toBe(coreToolCommands.size);
    expect(core.length).toBe(32);
    const names = core.map((t) => t.name);
    expect(names).toContain("cell_patch");
    expect(names).toContain("notebook_search");
    expect(names).toContain("kernel_scope");
    for (const tool of core) {
      expect(tool.outputSchema).toBeUndefined();
      expect(tool.inputSchema).toBeDefined();
    }
    const bytes = Buffer.byteLength(JSON.stringify(core), "utf8");
    expect(bytes).toBeLessThan(20_480);
  });

  it("exposes only non-mutating, non-destructive core tools in 'readonly' mode", () => {
    const readonly = tools("readonly");
    const expectedReadonly = publicCommands().filter(
      (c) => coreToolCommands.has(c.name) && !c.tags.mutating && !c.tags.destructive,
    );
    expect(readonly.length).toBe(expectedReadonly.length);
    expect(readonly.length).toBe(18);
    const names = readonly.map((t) => t.name);
    expect(names).toContain("notebook_search");
    expect(names).toContain("kernel_scope");
    expect(names).toContain("notebook_get");
    expect(names).toContain("cell_get");
    expect(names).not.toContain("cell_patch");
    expect(names).not.toContain("cell_update");
    expect(names).not.toContain("cell_add");
    expect(names).not.toContain("cell_delete");
    expect(names).not.toContain("cell_run");
    expect(names).not.toContain("notebook_run");
    expect(names).not.toContain("kernel_restart");
    expect(names).not.toContain("packages_add");
    for (const tool of readonly) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.outputSchema).toBeUndefined();
    }
    const bytes = Buffer.byteLength(JSON.stringify(readonly), "utf8");
    expect(bytes).toBeLessThan(12_000);
  });

  it("exposes every public command when set is 'all'", () => {
    const all = tools("all");
    expect(all.length).toBe(publicCommands().length);
    for (const tool of all) expect(tool.outputSchema).toBeUndefined();
  });

  it("resolves tools strictly within the active set and refuses internal/unknown/disallowed names", () => {
    expect(commandOfTool("cell_run")?.name).toBe("cell.run");
    expect(commandOfTool("cell_patch")?.name).toBe("cell.patch");
    expect(commandOfTool("notebook_search")?.name).toBe("notebook.search");
    expect(commandOfTool("kernel_scope")?.name).toBe("kernel.scope");
    expect(commandOfTool("settings_set")).toBeUndefined();
    expect(commandOfTool("notebook_delete")).toBeUndefined();
    expect(commandOfTool("secrets_set")).toBeUndefined();

    // readonly mode allows read-only core tools and hard-blocks mutating/destructive/non-core tools
    expect(commandOfTool("notebook_search", "readonly")?.name).toBe("notebook.search");
    expect(commandOfTool("kernel_scope", "readonly")?.name).toBe("kernel.scope");
    expect(commandOfTool("cell_get", "readonly")?.name).toBe("cell.get");
    expect(commandOfTool("cell_patch", "readonly")).toBeUndefined();
    expect(commandOfTool("cell_update", "readonly")).toBeUndefined();
    expect(commandOfTool("cell_add", "readonly")).toBeUndefined();
    expect(commandOfTool("cell_delete", "readonly")).toBeUndefined();
    expect(commandOfTool("cell_run", "readonly")).toBeUndefined();
    expect(commandOfTool("notebook_run", "readonly")).toBeUndefined();
    expect(commandOfTool("kernel_restart", "readonly")).toBeUndefined();
    expect(commandOfTool("settings_get", "readonly")).toBeUndefined();

    expect(commandOfTool("settings_set", "all")?.name).toBe("settings.set");
    expect(commandOfTool("notebook_delete", "all")?.name).toBe("notebook.delete");
    expect(commandOfTool("bridge_call")).toBeUndefined();
    expect(commandOfTool("bridge_call", "readonly")).toBeUndefined();
    expect(commandOfTool("bridge_call", "all")).toBeUndefined();
    expect(commandOfTool("nonexistent_tool", "all")).toBeUndefined();
  });
});
