// The uninstall plan and the profile line, as `nimbo uninstall` shows and applies them.
import { describe, expect, it } from "vitest";

import { profileMarker, uninstallPlan, withoutProfileLine } from "./uninstallPlan.js";

describe("the profile line", () => {
  it("removes the installer's two lines and nothing else", () => {
    const profile = `export A=1\n\n${profileMarker}\nexport PATH="$HOME/.local/bin:$PATH"\nalias ll='ls -l'\n`;
    expect(withoutProfileLine(profile)).toBe("export A=1\nalias ll='ls -l'\n");
    expect(withoutProfileLine("export B=2\n")).toBe("export B=2\n");
  });
});

const facts = {
  dataDir: "/d",
  versions: [
    { version: "0.1.0", size: 100 },
    { version: "0.2.0", size: 200 },
  ],
  duckdb: 0,
  bin: "/h/.local/bin/nimbo",
  owned: true,
  profiles: ["/h/.zshrc"],
  configDir: "/h/.config/nimbo",
  purge: false,
  registrations: [{ agent: "claude-code" as const, scope: "user", command: "/h/.local/bin/nimbo" }],
  removeMcp: true,
};
const paths = (items: readonly { path?: string }[]) => items.map((item) => item.path ?? "");

describe("the uninstall plan", () => {
  it("removes the versions, the link, the PATH line and the registrations, and keeps settings and workspaces", () => {
    const plan = uninstallPlan(facts);
    expect(paths(plan.remove)).toEqual([
      "/d/versions/0.1.0",
      "/d/versions/0.2.0",
      "/h/.local/bin/nimbo",
      "/h/.zshrc",
      "",
    ]);
    expect(plan.keep.map((item) => item.label)).toEqual([
      "your settings",
      "every workspace and its .jsnb/ folder",
    ]);
  });
});

describe("the uninstall plan with other choices", () => {
  it("moves the settings, a foreign command and kept registrations to the side they belong", () => {
    const plan = uninstallPlan({
      ...facts,
      purge: true,
      owned: false,
      removeMcp: false,
      duckdb: 5,
    });
    expect(paths(plan.remove)).toEqual([
      "/d/versions/0.1.0",
      "/d/versions/0.2.0",
      "/d/duckdb",
      "/h/.zshrc",
      "/h/.config/nimbo",
    ]);
    expect(plan.keep.map((item) => item.label)).toEqual([
      "a command that is not this install's link",
      "the MCP registration in Claude Code (user scope)",
      "every workspace and its .jsnb/ folder",
    ]);
  });
});
