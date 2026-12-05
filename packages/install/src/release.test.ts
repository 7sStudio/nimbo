// The update engine over real tarballs from a local releases folder: the latest release read, installed beside the
// running version and linked, a forged checksum refused with nothing changed, the lock a live installer holds, and an
// installed version taken as it is.
import { spawn } from "node:child_process";
import { existsSync, readlinkSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FakeInstall, ReleasesFolder } from "@jsnb/test-tools/releases";
import { installFake, releasesFolder, releaseTarget } from "@jsnb/test-tools/releases";
import { afterEach, describe, expect, it } from "vitest";

import { findInstallation } from "./installation.js";
import { lockDirOf, startedOf } from "./lock.js";
import type { Installer } from "./release.js";
import { installerOf, installRelease, isInstalled, readRelease } from "./release.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setUp(): Promise<{
  releases: ReleasesFolder;
  install: FakeInstall;
  installer: Installer;
}> {
  const home = await mkdtemp(join(tmpdir(), "nimbo-update-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const releases = await releasesFolder();
  cleanups.push(releases.remove);
  const install = await installFake(home, { version: "0.1.0" });
  const installation = await findInstallation(join(install.dataDir, "versions", "0.1.0", "app"));
  return { releases, install, installer: installerOf(installation) };
}

describe("an update from a local releases folder", () => {
  it("reads the latest release and installs it beside the running version, the launcher pointed at it", async () => {
    const { releases, install, installer } = await setUp();
    await releases.publish({ version: "0.2.0", notes: "https://example.invalid/notes" });
    const found = await readRelease(releases.base, undefined, releaseTarget, "0.1.0");
    expect(found.manifest.version).toBe("0.2.0");
    expect(found.manifest.notes).toBe("https://example.invalid/notes");
    expect(isInstalled(install.dataDir, "0.2.0")).toBe(false);
    const steps: string[] = [];
    const sweep = await installRelease(installer, found, {
      keep: ["0.1.0"],
      onStep: (step) => {
        steps.push(step.kind);
      },
    });
    expect(steps).toEqual(["download", "downloaded", "verified", "unpacked", "linked"]);
    expect(isInstalled(install.dataDir, "0.2.0")).toBe(true);
    expect(readlinkSync(install.bin)).toBe(
      join(install.dataDir, "versions", "0.2.0", "bin", "nimbo"),
    );
    // the running version stays while it runs
    expect(sweep.removed).toEqual([]);
    expect([...sweep.kept.keys()]).toEqual(["0.1.0"]);
    expect(existsSync(join(install.dataDir, "versions", "0.1.0", "bin", "nimbo"))).toBe(true);
  });
});

describe("an update whose download does not match", () => {
  it("is refused before anything is unpacked, and the launcher stays", async () => {
    const { releases, install, installer } = await setUp();
    await releases.publish({ version: "0.2.0" }, { sha256: "0".repeat(64) });
    const found = await readRelease(releases.base, undefined, releaseTarget, "0.1.0");
    await expect(installRelease(installer, found)).rejects.toThrow(/does not match its checksum/u);
    expect(isInstalled(install.dataDir, "0.2.0")).toBe(false);
    expect(readlinkSync(install.bin)).toBe(
      join(install.dataDir, "versions", "0.1.0", "bin", "nimbo"),
    );
    expect((await readdir(join(install.dataDir, "versions"))).sort()).toEqual(["0.1.0"]);
  });
});

describe("an update while another install holds the lock", () => {
  it("stops at once, naming the holder", async () => {
    const { releases, installer } = await setUp();
    await releases.publish({ version: "0.2.0" });
    const found = await readRelease(releases.base, undefined, releaseTarget, "0.1.0");
    const holder = spawn("sleep", ["30"], { stdio: "ignore" });
    cleanups.push(() => {
      holder.kill();
      return Promise.resolve();
    });
    const pid = holder.pid ?? 0;
    const lock = lockDirOf(installer.dataDir);
    await mkdir(lock);
    await writeFile(join(lock, "pid"), `${String(pid)}\n`);
    await writeFile(join(lock, "started"), `${await startedOf(pid)}\n`);
    await writeFile(join(lock, "command"), "sh install.sh\n");
    const started = Date.now();
    await expect(installRelease(installer, found)).rejects.toMatchObject({
      name: "InstallBusy",
      data: { pid, command: "sh install.sh" },
    });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("an update installed already", () => {
  it("is taken as it is with reuse, nothing downloaded", async () => {
    const { releases, installer } = await setUp();
    await releases.publish({ version: "0.2.0" });
    const found = await readRelease(releases.base, undefined, releaseTarget, "0.1.0");
    await installRelease(installer, found, { keep: ["0.1.0"] });
    // the tarball is gone: a second install that downloaded would fail
    await rm(join(releases.base, "latest", "download", found.artefact.file));
    const steps: string[] = [];
    await installRelease(installer, found, {
      keep: ["0.1.0"],
      reuse: true,
      onStep: (step) => {
        steps.push(step.kind);
      },
    });
    expect(steps).toEqual(["reused", "linked"]);
  });
});
