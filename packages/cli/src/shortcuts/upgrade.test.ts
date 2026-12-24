// `nimbo upgrade` (alias `update`): install-method detection, --dry-run, --json, and real child-process exit handling.
import { spawn } from "node:child_process";

import { describe, expect, it } from "vitest";

import { exitCodes } from "../errors/exit.js";
import { testIo } from "../fixtures/io.js";
import { shortcutNamed } from "./all.js";
import { detectInstallMethod, runUpgrade } from "./upgrade.js";

describe("detectInstallMethod", () => {
  it("detects Homebrew on Apple Silicon, Intel macOS, and Linuxbrew", () => {
    for (const path of [
      "/opt/homebrew/Cellar/nimbo/0.4.3/libexec/lib/node_modules/nimbo/node_modules/@jsnb/cli/dist/shortcuts/upgrade.js",
      "/usr/local/Cellar/nimbo/0.4.3/libexec/lib/node_modules/nimbo/node_modules/@jsnb/cli/dist/shortcuts/upgrade.js",
      "/home/linuxbrew/.linuxbrew/Cellar/nimbo/0.4.3/libexec/lib/node_modules/nimbo/node_modules/@jsnb/cli/dist/shortcuts/upgrade.js",
    ]) {
      expect(detectInstallMethod(path)).toEqual({
        method: "homebrew",
        command: "brew",
        args: ["upgrade", "7sStudio/nimbo/nimbo"],
      });
    }
  });

  it("detects global pnpm, yarn, bun, and npm installs", () => {
    expect(
      detectInstallMethod(
        "/Users/dev/Library/pnpm/global/5/node_modules/@7sstudio/nimbo/node_modules/@jsnb/cli/dist/shortcuts/upgrade.js",
      ),
    ).toEqual({ method: "pnpm", command: "pnpm", args: ["add", "-g", "@7sstudio/nimbo@latest"] });

    expect(
      detectInstallMethod(
        "/Users/dev/.config/yarn/global/node_modules/@7sstudio/nimbo/node_modules/@jsnb/cli/dist/shortcuts/upgrade.js",
      ),
    ).toEqual({
      method: "yarn",
      command: "yarn",
      args: ["global", "add", "@7sstudio/nimbo@latest"],
    });

    expect(
      detectInstallMethod(
        "/Users/dev/.bun/install/global/node_modules/@7sstudio/nimbo/node_modules/@jsnb/cli/dist/shortcuts/upgrade.js",
      ),
    ).toEqual({ method: "bun", command: "bun", args: ["add", "-g", "@7sstudio/nimbo@latest"] });

    expect(
      detectInstallMethod(
        "/Users/dev/.nvm/versions/node/v24.0.0/lib/node_modules/@7sstudio/nimbo/node_modules/@jsnb/cli/dist/shortcuts/upgrade.js",
      ),
    ).toEqual({ method: "npm", command: "npm", args: ["install", "-g", "@7sstudio/nimbo@latest"] });

    expect(
      detectInstallMethod(
        "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@7sstudio\\nimbo\\node_modules\\@jsnb\\cli\\dist\\shortcuts\\upgrade.js",
      ),
    ).toEqual({ method: "npm", command: "npm", args: ["install", "-g", "@7sstudio/nimbo@latest"] });
  });

  it("identifies a local source checkout and does not misclassify npx or project-local installs as global npm", () => {
    expect(
      detectInstallMethod("/Users/dev/Developer/jsnotebook/packages/cli/dist/shortcuts/upgrade.js"),
    ).toEqual({ method: "source", command: "", args: [] });
    expect(
      detectInstallMethod(
        "/Users/dev/.npm/_npx/1234abcd/node_modules/@7sstudio/nimbo/dist/main.js",
      ),
    ).toEqual({ method: "source", command: "", args: [] });
    expect(
      detectInstallMethod("/Users/dev/my-app/node_modules/@7sstudio/nimbo/dist/main.js"),
    ).toEqual({
      method: "source",
      command: "",
      args: [],
    });
  });
});

describe("runUpgrade", () => {
  it("exposes both upgrade and update alias via shortcutNamed", () => {
    expect(shortcutNamed("upgrade")?.name).toBe("upgrade");
    expect(shortcutNamed("update")?.name).toBe("upgrade");
  });

  it("prints the detected command without executing under --dry-run", async () => {
    const io = testIo({ cwd: "/" });
    const brewPath =
      "/opt/homebrew/Cellar/nimbo/0.4.3/libexec/lib/node_modules/nimbo/node_modules/@jsnb/cli/dist/shortcuts/upgrade.js";
    const code = await runUpgrade(["--dry-run"], io, brewPath);
    expect(code).toBe(exitCodes.ok);
    expect(io.out()).toContain("Detected homebrew install");
    expect(io.out()).toContain("brew upgrade 7sStudio/nimbo/nimbo");
  });

  it("outputs structured JSON under --dry-run --json", async () => {
    const io = testIo({ cwd: "/" });
    const npmPath =
      "/usr/local/lib/node_modules/@7sstudio/nimbo/node_modules/@jsnb/cli/dist/shortcuts/upgrade.js";
    const code = await runUpgrade(["--dry-run", "--json"], io, npmPath);
    expect(code).toBe(exitCodes.ok);
    expect(JSON.parse(io.out())).toMatchObject({
      method: "npm",
      command: "npm",
      args: ["install", "-g", "@7sstudio/nimbo@latest"],
      dryRun: true,
    });
  });

  it("explains how to rebuild when running from a source checkout", async () => {
    const io = testIo({ cwd: "/" });
    const code = await runUpgrade(
      [],
      io,
      "/Users/dev/Developer/jsnotebook/packages/cli/dist/shortcuts/upgrade.js",
    );
    expect(code).toBe(exitCodes.ok);
    expect(io.out()).toContain("local source checkout");
  });

  it("spawns the detected upgrade command and propagates its exit status", async () => {
    const calls: { command: string; args: readonly string[] }[] = [];
    const io = testIo({
      cwd: "/",
      spawn: (command, args) => {
        calls.push({ command, args });
        return spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
      },
    });
    const brewPath =
      "/opt/homebrew/Cellar/nimbo/0.4.3/libexec/lib/node_modules/nimbo/node_modules/@jsnb/cli/dist/shortcuts/upgrade.js";
    const code = await runUpgrade([], io, brewPath);
    expect(code).toBe(exitCodes.ok);
    expect(calls).toEqual([{ command: "brew", args: ["upgrade", "7sStudio/nimbo/nimbo"] }]);
  });

  it("returns error exit code when the package manager exits non-zero", async () => {
    const io = testIo({
      cwd: "/",
      spawn: () => spawn(process.execPath, ["-e", "process.exit(1)"], { stdio: "ignore" }),
    });
    const npmPath =
      "/usr/local/lib/node_modules/@7sstudio/nimbo/node_modules/@jsnb/cli/dist/shortcuts/upgrade.js";
    const code = await runUpgrade(["--json"], io, npmPath);
    expect(code).toBe(exitCodes.failure);
    expect(JSON.parse(io.out())).toMatchObject({ method: "npm", dryRun: false, exitCode: 1 });
  });
});
