// The kernels' Node through the daemon, over a home of the test's own laid out as nvm lays its folders out: the daemon's
// Node with no .nvmrc; the newest installed match of .nvmrc or .node-version once the file says so, read again without
// a restart, and the kernel started on it; the setting over both; a version not installed or too old leaving the daemon's
// Node, reported. node.use, node.pin, node.list. node.install through a FAKE nvm.sh in that home that records its
// arguments and its environment and prints progress (no network, no real install): the version passed as an argument,
// no profile read, a minimal environment; a failure's decisive line and what to do; a cancel; one install at a time; no
// manager at all. node.versions from a local mirror, never with a registry's credentials.
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Workspace } from "@jsnb/test-tools/workspace";
import { withWorkspace } from "@jsnb/test-tools/workspace";
import { describe, expect, it, onTestFinished } from "vitest";

import type { Daemon } from "../../fixtures/daemon.js";
import { startDaemon } from "../../fixtures/daemon.js";

async function folder(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "nimbo-node-home-"));
  onTestFinished(() => rm(path, { recursive: true, force: true }));
  return path;
}

/** A Node at `path` that is this process's Node, marking `path.ran` each time it starts. */
async function wrapperNode(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/bin/sh\necho ran >> "${path}.ran"\nexec "${process.execPath}" "$@"\n`);
  await chmod(path, 0o755);
}

/** A Node at `path` that says it is `version` and does nothing else. */
async function fakeNode(path: string, version: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/bin/sh\necho v${version}\n`);
  await chmod(path, 0o755);
}

/** An nvm.sh whose `nvm install` records its arguments and environment, prints nvm's lines, and lays the version's
 * folder out with a Node that is this process's; 99 is not found, 25 takes long. */
const fakeNvm = (dir: string) => `
nvm() {
  printf '%s\\n' "$@" > "${dir}/args"
  env | sort > "${dir}/env"
  case "$2" in
    99) echo "Version '99' not found - try \\\`nvm ls-remote\\\` to browse available versions." >&2; return 3 ;;
    25) echo "Downloading and installing node v25.0.0..."; sleep 30; return 0 ;;
  esac
  echo "Downloading and installing node v$2..."
  echo "Downloading https://nodejs.org/dist/v$2/node-v$2.tar.xz..."
  echo "######################                                                    30.0%"
  echo "Computing checksum with shasum -a 256"
  echo "Checksums matched!"
  mkdir -p "${dir}/versions/node/v$2/bin"
  printf '#!/bin/sh\\nexec "%s" "$@"\\n' "${process.execPath}" > "${dir}/versions/node/v$2/bin/node"
  chmod +x "${dir}/versions/node/v$2/bin/node"
  echo "Now using node v$2"
}
`;

type Setup = {
  readonly daemon: Daemon;
  readonly ws: Workspace;
  readonly home: string;
  readonly nvm: string;
  /** nvm's Node 26.9.9, a wrapper of this process's. */
  readonly node26: string;
  readonly node22: string;
};

/** A daemon whose Nodes are looked for in a home of the test's: nvm's 26.9.9 (this process's Node) and 22.3.0 (too old),
 * and nvm.sh when `withNvm`. */
async function withNodes(
  fn: (setup: Setup) => Promise<void>,
  options: { readonly withNvm?: boolean; readonly env?: Record<string, string> } = {},
): Promise<void> {
  const home = await folder();
  const nvm = join(home, ".nvm");
  const node26 = join(nvm, "versions", "node", "v26.9.9", "bin", "node");
  const node22 = join(nvm, "versions", "node", "v22.3.0", "bin", "node");
  await wrapperNode(node26);
  await fakeNode(node22, "22.3.0");
  if (options.withNvm === true) await writeFile(join(nvm, "nvm.sh"), fakeNvm(nvm));
  // a profile that would say it was read
  for (const profile of [".bashrc", ".bash_profile", ".profile", ".zshrc"])
    await writeFile(join(home, profile), `echo read >> "${home}/profile-read"\n`);
  await withWorkspace(async (ws) => {
    const env = {
      PATH: "/usr/bin:/bin",
      HOME: home,
      NVM_DIR: nvm,
      N_PREFIX: join(home, "n"),
      ...options.env,
    };
    const daemon = await startDaemon(ws, { nodes: { env, home, homebrew: [], checkMs: 50 } });
    try {
      await fn({ daemon, ws, home, nvm, node26, node22 });
    } finally {
      await daemon.stop();
    }
  });
}

const changed = (daemon: Daemon, from: string) =>
  daemon.events.until("node.changed", (event) => event.data.from === from, 5000);

describe("the kernels' Node", () => {
  it("is the daemon's, then .nvmrc's newest installed match, read again without a restart; the setting wins", async () => {
    await withNodes(async ({ daemon, ws, node26 }) => {
      const { client } = daemon;
      expect(await client.workspace.info()).toMatchObject({
        nodeVersion: process.versions.node,
        nodeFrom: "daemon",
        nodeWanted: null,
      });
      await writeFile(ws.path(".nvmrc"), "# the project's Node\nv26\n");
      await changed(daemon, ".nvmrc");
      expect(await client.workspace.info()).toMatchObject({
        nodeVersion: "26.9.9",
        nodeFrom: ".nvmrc",
        nodeWanted: { file: ".nvmrc", spec: "v26", version: "26.9.9", path: node26, usable: true },
      });
      // a kernel starts on it
      await client.notebook.create({ path: "n.jsnb" });
      const added = await client.cell.add({
        notebook: "n.jsnb",
        type: "server",
        source: "process.versions.node",
        run: true,
      });
      expect(added.execution?.status).toBe("ok");
      expect(await readFile(`${node26}.ran`, "utf8")).toContain("ran");
      // the setting wins at once
      await client.settings.set({ key: "kernel.nodePath", value: process.execPath });
      expect(await client.workspace.info()).toMatchObject({
        nodeVersion: process.versions.node,
        nodeFrom: "setting",
      });
      await client.settings.set({ key: "kernel.nodePath", reset: true });
      expect((await client.workspace.info()).nodeFrom).toBe(".nvmrc");
    });
  });

  it("stays on the daemon's Node for a version not installed or too old, and says what was asked", async () => {
    await withNodes(async ({ daemon, ws, node22 }) => {
      const { client } = daemon;
      await writeFile(ws.path(".node-version"), "30\n");
      await daemon.events.until("node.changed", () => true, 5000);
      expect(await client.workspace.info()).toMatchObject({
        nodeFrom: "daemon",
        nodeWanted: { file: ".node-version", spec: "30", version: null, path: null, usable: false },
      });
      await writeFile(ws.path(".nvmrc"), "22\n"); // .nvmrc before .node-version
      await daemon.events.until("node.changed", (event) => event.seq > 0, 5000);
      await expect
        .poll(async () => (await client.workspace.info()).nodeWanted)
        .toEqual({ file: ".nvmrc", spec: "22", version: "22.3.0", path: node22, usable: false });
      expect((await client.workspace.info()).nodeFrom).toBe("daemon");
      const list = await client.node.list({});
      expect(list.nodes.find((each) => each.path === node22)).toEqual({
        version: "22.3.0",
        path: node22,
        sources: ["nvm"],
        usable: false,
        reason: "needs Node 26+",
      });
      expect(list).toMatchObject({ minimum: 26, installer: null, missing: "nvm not found" });
    });
  });
});

describe("node.use and node.pin", () => {
  it("writes the setting for another Node, removes it for the one the files or the daemon give, refuses the rest", async () => {
    await withNodes(async ({ daemon, ws, node26, node22 }) => {
      const { client } = daemon;
      // the version is what the binary answers: this process's, under nvm's folder name
      expect((await client.node.use({ version: "26" })).current).toEqual({
        version: process.versions.node,
        path: node26,
        from: "setting",
      });
      expect(
        (await client.settings.get({ key: "kernel.nodePath" })).values["kernel.nodePath"],
      ).toMatchObject({ value: node26, source: "workspace" });
      // the daemon's own Node is what the kernels run on with no setting: the setting goes
      expect((await client.node.use({ path: process.execPath })).current.from).toBe("daemon");
      expect((await client.workspace.info()).nodeFrom).toBe("daemon");
      await expect(client.node.use({ path: node22 })).rejects.toMatchObject({
        data: { name: "NodeUnusable" },
      });
      await expect(client.node.use({ version: "30" })).rejects.toMatchObject({
        data: { name: "NodeNotFound" },
      });
      await expect(client.node.use({ version: "26", reset: true })).rejects.toThrow(
        /one of path, version or reset/u,
      );
      // .nvmrc pinned to the version the kernels run on (what its binary answers), then followed: the daemon's Node is
      // that version's installed match here
      await client.node.use({ version: "26" });
      const pinned = `${process.versions.node}\n`;
      expect(await client.node.pin({})).toEqual({ path: ".nvmrc", text: pinned });
      expect(await readFile(ws.path(".nvmrc"), "utf8")).toBe(pinned);
      expect((await client.node.use({ reset: true })).current).toMatchObject({
        from: ".nvmrc",
        version: process.versions.node,
      });
      await client.node.pin({ version: "v26.9.9" });
      expect((await client.workspace.info()).nodeWanted).toMatchObject({
        spec: "26.9.9",
        path: node26,
      });
    });
  });

  it("leaves an .nvmrc that is a link alone", async () => {
    await withNodes(async ({ daemon, ws, home }) => {
      const target = join(home, "target");
      await writeFile(target, "kept\n");
      await symlink(target, ws.path(".nvmrc"));
      await expect(daemon.client.node.pin({ version: "26" })).rejects.toMatchObject({
        data: { name: "NodePinRefused" },
      });
      expect(await readFile(target, "utf8")).toBe("kept\n");
    });
  });
});

describe("node.install", () => {
  it("runs nvm install with the version as an argument, no profile, a minimal environment, its progress as events", async () => {
    await withNodes(
      async ({ daemon, home, nvm }) => {
        const { client } = daemon;
        expect((await client.node.list({})).installer).toBe("nvm");
        const answer = await client.node.install({ version: "26.1.0" });
        expect(answer).toEqual({
          manager: "nvm",
          version: "26.1.0",
          path: join(nvm, "versions", "node", "v26.1.0", "bin", "node"),
        });
        expect((await readFile(join(nvm, "args"), "utf8")).split("\n")).toEqual([
          "install",
          "26.1.0",
          "",
        ]);
        const env = await readFile(join(nvm, "env"), "utf8");
        expect(env).toContain(`NVM_DIR=${nvm}\n`);
        expect(env).toContain(`HOME=${home}\n`);
        expect(env).not.toContain("SECRET_TOKEN");
        expect(env).not.toContain("npm_config_prefix");
        await expect(readFile(join(home, "profile-read"), "utf8")).rejects.toThrow();
        const lines = daemon.events
          .all()
          .flatMap((event) => (event.type === "node.progress" ? [event.data.line] : []));
        expect(lines).toContain("Checksums matched!");
        expect(lines.some((line) => line.endsWith("30.0%"))).toBe(true);
        await daemon.events.until("node.done", (event) => event.data.ok, 5000);
        const list = await client.node.list({});
        expect(list.nodes.map((each) => each.version)).toContain("26.1.0");
      },
      { withNvm: true, env: { SECRET_TOKEN: "s3cr3t", npm_config_prefix: "/elsewhere" } },
    );
  });

  it("fails with nvm's decisive line and what to do, ends a cancelled run, and runs one install at a time", async () => {
    await withNodes(
      async ({ daemon }) => {
        const { client } = daemon;
        const missing = await client.node
          .install({ version: "99" })
          .catch((error: unknown) => error);
        expect(missing).toMatchObject({
          data: {
            name: "NodeNotInstalled",
            data: {
              manager: "nvm",
              version: "99",
              exitCode: 3,
              remedy: "No such Node version: check it.",
            },
          },
        });
        expect(missing instanceof Error ? missing.message : "").toContain("Version '99' not found");
        const done = await daemon.events.until("node.done", (event) => !event.data.ok, 5000);
        expect(done.data.errorName).toBe("NodeNotInstalled");

        const slow = client.node.install({ version: "25" }).catch((error: unknown) => error);
        await daemon.events.until("node.progress", (event) => event.data.version === "25", 5000);
        await expect(client.node.install({ version: "26" })).rejects.toMatchObject({
          data: { name: "NodeInstallBusy" },
        });
        expect(await client.node.cancel({})).toEqual({ cancelled: "25" });
        expect(await slow).toMatchObject({ data: { name: "NodeInstallCancelled" } });
        expect(await client.node.cancel({})).toEqual({ cancelled: null });
        await expect(client.node.install({ version: "26; id" })).rejects.toMatchObject({
          code: -32602,
        });
      },
      { withNvm: true },
    );
  });

  it("says nvm is not found when no manager is there, and installs nothing", async () => {
    await withNodes(async ({ daemon }) => {
      await expect(daemon.client.node.install({ version: "26" })).rejects.toMatchObject({
        data: {
          name: "NodeManagerMissing",
          data: {
            reason: "nvm not found",
            page: "https://github.com/nvm-sh/nvm#installing-and-updating",
          },
        },
      });
    });
  });
});

describe("node.versions", () => {
  it("reads the mirror's index, the Current line and the supported LTS lines, never with a registry's token", async () => {
    const heard: { url: string; authorization: string | undefined }[] = [];
    const index = [
      { version: "v27.2.0", date: "2026-11-20", lts: false },
      { version: "v27.1.0", date: "2026-10-20", lts: false },
      { version: "v26.7.0", date: "2026-11-18", lts: "Lithium" },
      { version: "v24.12.0", date: "2026-10-01", lts: "Krypton" },
      { version: "v22.20.0", date: "2026-09-01", lts: "Jod" },
      { version: "v18.20.8", date: "2025-03-27", lts: "Hydrogen" },
      { version: "v23.11.0", date: "2025-04-01", lts: false },
      { version: "not a version", date: "x", lts: "<b>" },
      "junk",
    ];
    const server = createServer((request, response) => {
      heard.push({ url: request.url ?? "", authorization: request.headers.authorization });
      if (request.url === "/dist/index.json") response.end(JSON.stringify(index));
      else response.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    onTestFinished(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    );
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const mirror = `http://127.0.0.1:${String(port)}/dist`;
    await withNodes(
      async ({ daemon, home, ws }) => {
        await writeFile(join(home, ".npmrc"), `//127.0.0.1:${String(port)}/:_authToken=s3cr3t\n`);
        await writeFile(ws.path(".npmrc"), `registry=http://127.0.0.1:${String(port)}/dist\n`);
        const answer = await daemon.client.node.versions({});
        expect(answer).toEqual({
          mirror,
          versions: [
            { version: "27.2.0", lts: null, date: "2026-11-20", usable: true },
            { version: "26.7.0", lts: "Lithium", date: "2026-11-18", usable: true },
            { version: "24.12.0", lts: "Krypton", date: "2026-10-01", usable: false },
            { version: "22.20.0", lts: "Jod", date: "2026-09-01", usable: false },
          ],
        });
        expect(heard).toEqual([{ url: "/dist/index.json", authorization: undefined }]);
        // the index named Node 26's line: lts/lithium now matches it
        expect((await daemon.client.node.use({ version: "lts/lithium" })).current.path).toMatch(
          /v26\.9\.9/u,
        );
      },
      { env: { NVM_NODEJS_ORG_MIRROR: `${mirror}/` } },
    );
    await withNodes(
      async ({ daemon }) => {
        await expect(daemon.client.node.versions({})).rejects.toMatchObject({
          data: {
            name: "NodeVersionsFailed",
            data: { mirror: `${mirror}/missing`, reason: "it answered HTTP 404" },
          },
        });
      },
      { env: { NVM_NODEJS_ORG_MIRROR: `${mirror}/missing` } },
    );
  });
});
