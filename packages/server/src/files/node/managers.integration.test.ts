// The version manager node.install runs, found in a home of the test's: nvm by its nvm.sh first, else the one of fnm,
// mise and asdf found alone, none when several are; and the process each runs: the version an argument of its own, a
// minimal environment, the mirror passed on.
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { findInstaller, installRun } from "./managers.js";

async function folder(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "nimbo-managers-"));
  onTestFinished(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function executable(path: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, "#!/bin/sh\nexit 0\n");
  await chmod(path, 0o755);
}

describe("findInstaller", () => {
  it("takes nvm first, else the one other manager found alone, and says why there is none", async () => {
    const home = await folder();
    const bin = join(home, "bin");
    const env = { PATH: bin };
    expect(await findInstaller({ env, home, platform: "darwin", homebrew: [] })).toEqual({
      kind: "missing",
      reason: "nvm not found",
    });
    await executable(join(bin, "fnm"));
    expect(await findInstaller({ env, home, platform: "darwin", homebrew: [] })).toEqual({
      kind: "found",
      installer: { manager: "fnm", command: join(bin, "fnm") },
    });
    await executable(join(bin, "mise"));
    expect(await findInstaller({ env, home, platform: "darwin", homebrew: [] })).toEqual({
      kind: "missing",
      reason: "several managers (fnm, mise), no nvm",
    });
    await mkdir(join(home, ".nvm"), { recursive: true });
    await writeFile(join(home, ".nvm", "nvm.sh"), "nvm() { :; }\n");
    const found = await findInstaller({ env, home, platform: "darwin", homebrew: [] });
    expect(found).toMatchObject({
      kind: "found",
      installer: { manager: "nvm", dir: join(home, ".nvm"), script: join(home, ".nvm", "nvm.sh") },
    });
    // an NVM_DIR without nvm.sh is no nvm, whatever ~/.nvm holds
    expect(
      await findInstaller({
        env: { ...env, NVM_DIR: join(home, "empty") },
        home,
        platform: "darwin",
        homebrew: [],
      }),
    ).toMatchObject({ kind: "missing" });
  });
});

describe("installRun", () => {
  const env = {
    HOME: "/home/someone",
    PATH: "/usr/bin:/bin",
    HTTPS_PROXY: "http://proxy.example.test:3128",
    SECRET_TOKEN: "never",
    npm_config_prefix: "/elsewhere",
    BASH_ENV: "/home/someone/.evil",
  };

  it("runs nvm's script with the version as its own argument, in a minimal environment", () => {
    const run = installRun(
      { manager: "nvm", dir: "/n", script: "/n/nvm.sh", shell: "/bin/bash" },
      "22.3.0",
      { env, mirror: "https://mirror.example.test/node" },
    );
    expect(run.command).toBe("/bin/bash");
    expect(run.args.slice(0, 3)).toEqual(["--noprofile", "--norc", "-c"]);
    expect(run.args.slice(4)).toEqual(["nimbo-nvm", "22.3.0"]);
    expect(run.args[3]).not.toContain("22.3.0");
    expect(run.env).toEqual({
      TERM: "dumb",
      NO_COLOR: "1",
      HOME: "/home/someone",
      PATH: "/usr/bin:/bin",
      HTTPS_PROXY: "http://proxy.example.test:3128",
      NVM_DIR: "/n",
      NIMBO_NVM_SCRIPT: "/n/nvm.sh",
      NVM_NODEJS_ORG_MIRROR: "https://mirror.example.test/node",
    });
  });

  it("gives fnm, mise and asdf their own verbs, asdf's newest of a line for a partial version", () => {
    const args = (manager: "fnm" | "mise" | "asdf", version: string) =>
      installRun({ manager, command: `/bin/${manager}` }, version, { env }).args;
    expect(args("fnm", "v22")).toEqual(["install", "v22"]);
    expect(args("mise", "v22.3")).toEqual(["install", "node@22.3"]);
    expect(args("asdf", "22.3.0")).toEqual(["install", "nodejs", "22.3.0"]);
    expect(args("asdf", "22")).toEqual(["install", "nodejs", "latest:22"]);
  });
});
