// The machine's Nodes found in a home laid out as each version manager lays its folders out, with fake `node` scripts:
// a version folder's name gives the version without running anything; a binary on PATH outside a known layout is asked
// (`--version`); links to one file are one entry with every source; a file that is not executable, a folder named like
// a version with no binary and a version manager's shims are left out.
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { discoverNodes, versionOfLayout } from "./discover.js";

async function folder(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "nimbo-nodes-"));
  onTestFinished(() => rm(path, { recursive: true, force: true }));
  return path;
}

/** A fake node at `path`: it answers `version` to --version, and leaves a mark that it ran. */
async function fakeNode(path: string, version: string, mode = 0o755): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/bin/sh\necho ran >> "${path}.ran"\necho v${version}\n`);
  await chmod(path, mode);
}

const ran = (path: string) =>
  readFile(`${path}.ran`, "utf8").then(
    () => true,
    () => false,
  );

describe("discoverNodes", () => {
  it("finds every manager's Nodes by their folders, PATH's by asking, the daemon's, each file once", async () => {
    const home = await folder();
    const at = (...parts: string[]) => join(home, ...parts);
    const nvm = at(".nvm", "versions", "node", "v26.7.0", "bin", "node");
    await fakeNode(nvm, "26.7.0");
    await fakeNode(at(".nvm", "versions", "node", "v22.3.0", "bin", "node"), "22.3.0");
    await mkdir(at(".nvm", "versions", "node", "v25.0.0", "bin"), { recursive: true }); // no binary
    await fakeNode(
      at(".local", "share", "fnm", "node-versions", "v24.1.0", "installation", "bin", "node"),
      "24.1.0",
    );
    await fakeNode(at(".volta", "tools", "image", "node", "26.1.0", "bin", "node"), "26.1.0");
    await fakeNode(at(".asdf", "installs", "nodejs", "26.2.0", "bin", "node"), "26.2.0");
    await fakeNode(
      at(".local", "share", "mise", "installs", "node", "26.3.0", "bin", "node"),
      "26.3.0",
    );
    await fakeNode(at("n-prefix", "n", "versions", "node", "26.4.0", "bin", "node"), "26.4.0");
    await fakeNode(at("brew", "Cellar", "node@24", "24.2.0_1", "bin", "node"), "24.2.0");
    await fakeNode(at("brew", "Cellar", "node", "27.0.0", "bin", "node"), "27.0.0");
    // PATH: a plain Node that is asked, a link into nvm's folder, a shim, a file that is not executable
    const system = at("usr", "bin", "node");
    await fakeNode(system, "26.5.0");
    await mkdir(at("links"), { recursive: true });
    await symlink(nvm, at("links", "node"));
    await fakeNode(at(".asdf", "shims", "node"), "99.0.0");
    await fakeNode(at("plain", "node"), "26.6.0", 0o644);
    const PATH = [at("usr", "bin"), at("links"), at(".asdf", "shims"), at("plain")].join(":");

    const found = await discoverNodes({
      env: { PATH, N_PREFIX: at("n-prefix") },
      home,
      platform: "darwin",
      homebrew: [at("brew")],
      daemon: { path: process.execPath, version: process.versions.node },
    });
    const rows = found.map((each) => [each.text, each.sources.join(","), each.path]);
    expect(rows).toEqual(
      [
        [process.versions.node, "daemon", process.execPath],
        ["27.0.0", "homebrew", at("brew", "Cellar", "node", "27.0.0", "bin", "node")],
        ["26.7.0", "nvm,path", nvm],
        ["26.5.0", "path", system],
        ["26.4.0", "n", at("n-prefix", "n", "versions", "node", "26.4.0", "bin", "node")],
        [
          "26.3.0",
          "mise",
          at(".local", "share", "mise", "installs", "node", "26.3.0", "bin", "node"),
        ],
        ["26.2.0", "asdf", at(".asdf", "installs", "nodejs", "26.2.0", "bin", "node")],
        ["26.1.0", "volta", at(".volta", "tools", "image", "node", "26.1.0", "bin", "node")],
        ["24.2.0", "homebrew", at("brew", "Cellar", "node@24", "24.2.0_1", "bin", "node")],
        [
          "24.1.0",
          "fnm",
          at(".local", "share", "fnm", "node-versions", "v24.1.0", "installation", "bin", "node"),
        ],
        ["22.3.0", "nvm", at(".nvm", "versions", "node", "v22.3.0", "bin", "node")],
      ].sort(
        (a, b) =>
          (b[0] ?? "").localeCompare(a[0] ?? "", undefined, { numeric: true }) ||
          (a[2] ?? "").localeCompare(b[2] ?? ""),
      ),
    );
    // only the Node on PATH outside a known layout was run
    expect(await ran(system)).toBe(true);
    expect(await ran(nvm)).toBe(false);
    expect(await ran(at(".asdf", "shims", "node"))).toBe(false);
    expect(await ran(at("plain", "node"))).toBe(false);
  });

  it("takes NVM_DIR in place of ~/.nvm, and leaves out a binary that does not answer as a Node", async () => {
    const home = await folder();
    const nvmDir = join(home, "elsewhere");
    await fakeNode(join(nvmDir, "versions", "node", "v26.0.1", "bin", "node"), "26.0.1");
    await fakeNode(join(home, ".nvm", "versions", "node", "v26.0.2", "bin", "node"), "26.0.2");
    const liar = join(home, "bin", "node");
    await mkdir(dirname(liar), { recursive: true });
    await writeFile(liar, "#!/bin/sh\necho not a node\n");
    await chmod(liar, 0o755);
    const found = await discoverNodes({
      env: { PATH: join(home, "bin"), NVM_DIR: nvmDir, N_PREFIX: join(home, "none") },
      home,
      platform: "linux",
      homebrew: [],
      daemon: { path: "/nonexistent/node", version: "26.0.0" },
    });
    expect(found.map((each) => [each.text, each.sources])).toEqual([["26.0.1", ["nvm"]]]);
  });
});

describe("versionOfLayout", () => {
  it("reads the version of a known layout's folder, and of nothing else", () => {
    expect(versionOfLayout("/h/.nvm/versions/node/v22.3.0/bin/node")?.text).toBe("22.3.0");
    expect(versionOfLayout("/opt/homebrew/Cellar/node@22/22.3.0_1/bin/node")?.text).toBe("22.3.0");
    expect(versionOfLayout("/h/fnm/node-versions/v22.3.0/installation/bin/node")?.text).toBe(
      "22.3.0",
    );
    expect(versionOfLayout("/opt/tools/1.2.3/bin/node")).toBeUndefined();
    expect(versionOfLayout("/usr/bin/node")).toBeUndefined();
  });
});
