// CLI top-level dispatch: --color ordering, bare global flags not launching Home,
// rejecting extra flags after --help/--version, and strict mcp --tools validation.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { exitCodes } from "./errors/exit.js";
import { testIo } from "./fixtures/io.js";
import { run } from "./run.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

describe("CLI flag parsing and dispatch", () => {
  it("does not launch Home when only --color=never is passed inside a workspace on a TTY", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nimbo-cli-run-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    await mkdir(join(dir, ".nimbo"), { recursive: true });

    const io = testIo({ cwd: dir, isTTY: true, outputIsTTY: true });
    const code = await run(["--color=never"], io);
    expect(code).toBe(exitCodes.usage);
    expect(io.err()).toContain("nimbo");
  });

  it("strips --color before reordering leading global flags", async () => {
    const io = testIo({ cwd: "/" });
    const code = await run(["--color=never", "--json", "upgrade", "--dry-run"], io);
    expect(code).toBe(exitCodes.ok);
    const parsed = JSON.parse(io.out()) as { method?: string };
    expect(typeof parsed.method).toBe("string");
  });

  it("rejects unknown extra flags after --help and --version with exit 2", async () => {
    const ioHelp = testIo({ cwd: "/" });
    expect(await run(["--help", "--unknown-flag"], ioHelp)).toBe(exitCodes.usage);
    expect(ioHelp.err()).toContain("--unknown-flag");

    const ioVersion = testIo({ cwd: "/" });
    expect(await run(["--version", "--unknown-flag"], ioVersion)).toBe(exitCodes.usage);
    expect(ioVersion.err()).toContain("--unknown-flag");
  });

  it("rejects invalid --tools values on nimbo mcp with exit 2", async () => {
    const io = testIo({ cwd: "/" });
    const code = await run(["mcp", "--tools=bogus"], io);
    expect(code).toBe(exitCodes.usage);
    expect(io.err()).toContain("core");
    expect(io.err()).toContain("readonly");
    expect(io.err()).toContain("all");
  });

  it("documents --tools=<core|readonly|all> in nimbo mcp --help", async () => {
    const io = testIo({ cwd: "/" });
    const code = await run(["mcp", "--help"], io);
    expect(code).toBe(exitCodes.ok);
    expect(io.out()).toContain("--tools=<core|readonly|all>");
  });
});
