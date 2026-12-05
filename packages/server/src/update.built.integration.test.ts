// Restart to Update on the built daemon, run from an installer's install of small releases whose app links this
// repository's built server and UI: the update checked, installed beside the running version and restarted onto with
// a notebook open, the new daemon on the same port with the same token and the notebook as it was, the old version
// removed once its daemon has gone; then a release whose daemon does not start, after which the old version starts
// again, the launcher points back at it and the status says why, on another port whose address it gives when another
// program took the old one meanwhile. Then signed releases, the daemon a build that trusts throwaway keys: a release
// signed by a trusted key (the backup one too) installs and says which key signed it; an unsigned one, a changed
// manifest, a changed tarball, one signed by a key it does not trust and an older one offered as the latest are each
// refused, the installed version untouched and the state failed with the refusal.
import { spawn } from "node:child_process";
import { existsSync, readlinkSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { ServerFile } from "@jsnb/core";
import type { SigningPair } from "@jsnb/test-tools/releases";
import { installFake, releasesFolder, signingPair, trustingBuild } from "@jsnb/test-tools/releases";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { bodyOf, postRpc } from "./fixtures/raw.js";

const packageDir = (name: string): string =>
  fileURLToPath(new URL(`../../${name}`, import.meta.url));
const links = { server: packageDir("server"), ui: packageDir("ui") };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const serverFile = async (ws: string) =>
  ServerFile.parse(JSON.parse(await readFile(join(ws, ".jsnb", "server.json"), "utf8")));

/** One call over HTTP: its result, or its error as thrown. */
async function call(port: number, token: string, method: string, params: object = {}) {
  const answer = await postRpc(
    port,
    token,
    JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  );
  const body = bodyOf(answer) as { result?: unknown; error?: { message: string } };
  if (body.error !== undefined) throw new Error(body.error.message);
  return body.result as Record<string, unknown>;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A scratch home with the installer's install of 0.1.0 and a releases folder, and 0.1.0's daemon started: this
 * repository's build, or `signed`'s, whose releases its key signs and whose daemon trusts `signed.trusted`. */
async function setUp(signed?: { readonly signer: SigningPair; readonly links: typeof links }) {
  const home = await mkdtemp(join(tmpdir(), "nimbo-restart-"));
  const releases = await releasesFolder(signed?.signer);
  cleanups.push(async () => {
    const file = await serverFile(join(home, "ws")).catch(() => undefined);
    if (file !== undefined && alive(file.pid)) process.kill(file.pid, "SIGKILL");
    await releases.remove();
    await rm(home, { recursive: true, force: true });
  });
  const install = await installFake(home, { version: "0.1.0", links: signed?.links ?? links });
  const ws = join(home, "ws");
  await mkdir(ws);
  // notify: the check says what it found and the install waits for the call
  await mkdir(join(home, "config", "nimbo"), { recursive: true });
  await writeFile(join(home, "config", "nimbo", "settings.json"), '{ "update.mode": "notify" }\n');
  const version = join(install.dataDir, "versions", "0.1.0");
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_DATA_HOME: join(home, "data"),
    NIMBO_INSTALL_BASE: releases.base,
    NIMBO_CLI_ENTRY: install.cliEntry("0.1.0"),
  };
  const child = spawn(
    join(version, "node", "bin", "node"),
    [
      join(version, "app", "node_modules", "@jsnb", "server", "dist", "main.js"),
      ...["--workspace", ws, "--port", "0", "--user-config", join(home, "config", "nimbo")],
      ...["--ui", join(version, "app", "node_modules", "@jsnb", "ui", "dist")],
    ],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => {
      resolve(code);
    });
  });
  await new Promise<void>((resolve, reject) => {
    createInterface({ input: child.stdout }).once("line", () => {
      resolve();
    });
    void exited.then(() => {
      reject(new Error("the daemon exited before it listened"));
    });
  });
  const first = await serverFile(ws);
  return { home, ws, install, releases, first, exited };
}

/** Waits for server.json to name a live daemon other than `pid`. */
async function nextDaemon(ws: string, pid: number) {
  await expect
    .poll(
      async () => {
        const file = await serverFile(ws).catch(() => undefined);
        return file !== undefined && file.pid !== pid && alive(file.pid);
      },
      { timeout: 30_000, interval: 100 },
    )
    .toBe(true);
  return serverFile(ws);
}

describe("Restart to Update", () => {
  it("starts the new version on the same port with the same token, the open notebook as it was", async () => {
    const { ws, install, releases, first, exited } = await setUp();
    const { port, token } = first;
    await call(port, token, "notebook.create", { path: "demo.jsnb" });
    await call(port, token, "cell.add", {
      notebook: "demo.jsnb",
      type: "server",
      source: "const answer = 6 * 7;\nanswer",
      run: true,
    });
    await releases.publish({ version: "0.2.0", links });
    expect(await call(port, token, "update.check")).toMatchObject({
      current: "0.1.0",
      update: { state: "available", version: "0.2.0" },
    });
    expect(await call(port, token, "update.install")).toMatchObject({
      update: { state: "ready", version: "0.2.0" },
    });
    expect(readlinkSync(install.bin)).toBe(
      join(install.dataDir, "versions", "0.2.0", "bin", "nimbo"),
    );
    expect(await call(port, token, "update.restart", {})).toEqual({ version: "0.2.0" });
    expect(await exited).toBe(5);
    const next = await nextDaemon(ws, first.pid);
    expect({ port: next.port, token: next.token }).toEqual({ port, token });
    expect(await call(port, token, "update.status")).toMatchObject({
      current: "0.2.0",
      updatedFrom: "0.1.0",
    });
    expect(await call(port, token, "app.about")).toMatchObject({
      version: "0.2.0",
      install: { kind: "installer", location: join(install.dataDir, "versions", "0.2.0") },
    });
    // open again by the new daemon itself, as it was: no notebook.open needed
    await expect
      .poll(() => call(port, token, "notebook.get", { notebook: "demo.jsnb" }).catch(() => ({})), {
        timeout: 15_000,
      })
      .toMatchObject({ notebook: { path: "demo.jsnb" } });
    const opened = await call(port, token, "notebook.get", { notebook: "demo.jsnb" });
    expect(JSON.stringify(opened)).toContain("const answer = 6 * 7;");
    // the version it left goes once its daemon has ended
    await expect
      .poll(() => existsSync(join(install.dataDir, "versions", "0.1.0")), { timeout: 15_000 })
      .toBe(false);
    process.kill(next.pid, "SIGTERM");
    await expect.poll(() => alive(next.pid), { timeout: 15_000 }).toBe(false);
  });

  it("starts the old version again when the new one does not start, and says why", async () => {
    const { ws, install, releases, first, exited } = await setUp();
    const { port, token } = first;
    await call(port, token, "notebook.create", { path: "kept.jsnb" });
    await releases.publish({ version: "0.2.0", links, brokenDaemon: true });
    await call(port, token, "update.install");
    expect(await call(port, token, "update.restart", { force: true })).toEqual({
      version: "0.2.0",
    });
    expect(await exited).toBe(5);
    const again = await nextDaemon(ws, first.pid);
    expect({ port: again.port, token: again.token }).toEqual({ port, token });
    const status = await call(port, token, "update.status");
    expect(status).toMatchObject({
      current: "0.1.0",
      update: { state: "failed", retry: "restart", version: "0.2.0" },
    });
    expect(JSON.stringify(status.update)).toMatch(/this release's daemon does not start/u);
    await expect
      .poll(() => call(port, token, "notebook.get", { notebook: "kept.jsnb" }).catch(() => ({})), {
        timeout: 15_000,
      })
      .toMatchObject({ notebook: { path: "kept.jsnb" } });
    expect(readlinkSync(install.bin)).toBe(
      join(install.dataDir, "versions", "0.1.0", "bin", "nimbo"),
    );
    process.kill(again.pid, "SIGTERM");
    await expect.poll(() => alive(again.pid), { timeout: 15_000 }).toBe(false);
  });

  it("says the new address when another program took the port while the old version came back", async () => {
    const { ws, releases, first, exited } = await setUp();
    const { port, token } = first;
    await releases.publish({ version: "0.2.0", links, brokenDaemon: true });
    await call(port, token, "update.install");
    expect(await call(port, token, "update.restart", { force: true })).toEqual({
      version: "0.2.0",
    });
    // another program takes the port the moment the old daemon lets go of it
    const squatter = createServer();
    for (;;) {
      const taken = await new Promise<boolean>((resolve) => {
        squatter.once("error", () => {
          resolve(false);
        });
        squatter.listen(port, "127.0.0.1", () => {
          resolve(true);
        });
      });
      if (taken) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          squatter.close(() => {
            resolve();
          });
        }),
    );
    expect(await exited).toBe(5);
    const again = await nextDaemon(ws, first.pid);
    expect(again.port).not.toBe(port);
    const status = await call(again.port, again.token, "update.status");
    expect(status).toMatchObject({
      current: "0.1.0",
      update: { state: "failed", retry: "restart" },
    });
    expect(JSON.stringify(status.update)).toContain(
      `port ${String(port)} was taken, so it runs on port ${String(again.port)}`,
    );
    process.kill(again.pid, "SIGTERM");
    await expect.poll(() => alive(again.pid), { timeout: 15_000 }).toBe(false);
  });
});

/** Calls `method`, which must fail; its message. */
async function failing(port: number, token: string, method: string): Promise<string> {
  try {
    await call(port, token, method);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error(`${method} did not fail`);
}

describe("signed updates through the daemon", () => {
  const owner = signingPair();
  const backup = signingPair();
  const stranger = signingPair();
  const built = { dir: "", links };
  beforeAll(async () => {
    built.dir = await mkdtemp(join(tmpdir(), "nimbo-trusting-"));
    const trusting = await trustingBuild(built.dir, [owner.key, backup.key]);
    built.links = trusting;
  });
  afterAll(async () => {
    await rm(built.dir, { recursive: true, force: true });
  });

  it("refuses every release that is not the one a trusted key signed, and installs the ones that are", async () => {
    const { install, releases, first } = await setUp({ signer: owner, links: built.links });
    const { port, token } = first;
    const untouched = async () => {
      expect(readlinkSync(install.bin)).toBe(
        join(install.dataDir, "versions", "0.1.0", "bin", "nimbo"),
      );
      expect(existsSync(join(install.dataDir, "versions", "0.2.0"))).toBe(false);
      return call(port, token, "update.status");
    };
    expect(await call(port, token, "update.status")).toMatchObject({
      signing: { keys: [owner.key.id, backup.key.id] },
    });
    const refusedAtCheck = [
      [{ signer: null }, "it carries no signature (manifest.json.sig)"],
      [{ manifest: true }, `its signature by ${owner.key.id} does not match its manifest`],
      [{ signer: stranger }, `it is signed by ${stranger.key.id}, a key this nimbo does not trust`],
    ] as const;
    for (const [forged, says] of refusedAtCheck) {
      await releases.publish({ version: "0.2.0", links: built.links }, forged);
      expect(await failing(port, token, "update.check")).toContain(says);
      expect(await untouched()).toMatchObject({
        update: { state: "failed", retry: "check", refused: true },
      });
      expect(JSON.stringify((await untouched()).update)).toContain(says);
    }
    await releases.publish({ version: "0.0.9", links: built.links });
    expect(await failing(port, token, "update.check")).toContain(
      "it is nimbo 0.0.9, older than the installed 0.1.0",
    );
    expect(await untouched()).toMatchObject({ update: { state: "failed", refused: true } });
    // the manifest is the one signed, the tarball is not the one it pins
    await releases.publish({ version: "0.2.0", links: built.links }, { tarball: true });
    expect(await call(port, token, "update.check")).toMatchObject({
      update: { state: "available", version: "0.2.0", signedBy: owner.key.id },
    });
    expect(await failing(port, token, "update.install")).toContain("does not match its checksum");
    expect(await untouched()).toMatchObject({
      update: { state: "failed", retry: "install", version: "0.2.0", refused: true },
    });
    await releases.publish({ version: "0.2.0", links: built.links }, { signer: backup });
    expect(await call(port, token, "update.check")).toMatchObject({
      update: { state: "available", version: "0.2.0", signedBy: backup.key.id },
    });
    expect(await call(port, token, "update.install")).toMatchObject({
      update: { state: "ready", version: "0.2.0", signedBy: backup.key.id },
    });
    await releases.publish({ version: "0.3.0", links: built.links });
    expect(await call(port, token, "update.check")).toMatchObject({
      update: { state: "available", version: "0.3.0", signedBy: owner.key.id },
    });
    expect(await call(port, token, "update.install")).toMatchObject({
      update: { state: "ready", version: "0.3.0", signedBy: owner.key.id },
    });
    expect(readlinkSync(install.bin)).toBe(
      join(install.dataDir, "versions", "0.3.0", "bin", "nimbo"),
    );
  });
});
