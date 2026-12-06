// Restart to Update on the built daemon, run from an installer's install of small releases whose app links this
// repository's built server and UI: the update checked, installed beside the running version and restarted onto with
// a notebook open, the new daemon on the same port with the same token and the notebook as it was, the old version
// removed once its daemon has gone; then a release whose daemon does not start, after which the old version starts
// again, the launcher points back at it and the status says why, on another port whose address it gives when another
// program took the old one meanwhile. The outputs on screen come back after either as saved runs, from a hand-over file
// in `.jsnb/` (0600, secrets masked as in any file, deleted once used, the notebook file untouched), but onto a cell
// the file changed, and never at an ordinary start. Then signed releases, the daemon a build that trusts throwaway keys: a release
// signed by a trusted key (the backup one too) installs and says which key signed it; an unsigned one, a changed
// manifest, a changed tarball, one signed by a key it does not trust and an older one offered as the latest are each
// refused, the installed version untouched and the state failed with the refusal.
import { spawn } from "node:child_process";
import { existsSync, readlinkSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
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

type Env = Readonly<Record<string, string | undefined>>;

/** Starts the daemon of the installed `version` on `ws` with `env`; resolves once it listens. */
async function startDaemon(dataDir: string, version: string, ws: string, env: Env) {
  const dir = join(dataDir, "versions", version);
  const child = spawn(
    join(dir, "node", "bin", "node"),
    [
      join(dir, "app", "node_modules", "@jsnb", "server", "dist", "main.js"),
      ...[
        "--workspace",
        ws,
        "--port",
        "0",
        "--user-config",
        join(String(env.XDG_CONFIG_HOME), "nimbo"),
      ],
      ...["--ui", join(dir, "app", "node_modules", "@jsnb", "ui", "dist")],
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
  return { exited, file: await serverFile(ws) };
}

type SetUp = {
  /** Signed releases: this build's, whose releases its key signs and whose daemon trusts `signed.trusted`. */
  readonly signed?: { readonly signer: SigningPair; readonly links: typeof links };
  /** User settings besides update.mode. */
  readonly settings?: Readonly<Record<string, unknown>>;
  /** Files written into the workspace before the daemon starts. */
  readonly files?: Readonly<Record<string, string>>;
};

/** A scratch home with the installer's install of 0.1.0 and a releases folder, and 0.1.0's daemon started: this
 * repository's build, or `signed`'s. */
async function setUp({ signed, settings = {}, files = {} }: SetUp = {}) {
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
  for (const [name, text] of Object.entries(files)) await writeFile(join(ws, name), text);
  // notify: the check says what it found and the install waits for the call
  await mkdir(join(home, "config", "nimbo"), { recursive: true });
  await writeFile(
    join(home, "config", "nimbo", "settings.json"),
    `${JSON.stringify({ "update.mode": "notify", ...settings })}\n`,
  );
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_DATA_HOME: join(home, "data"),
    NIMBO_INSTALL_BASE: releases.base,
    NIMBO_CLI_ENTRY: install.cliEntry("0.1.0"),
  };
  const { exited, file: first } = await startDaemon(install.dataDir, "0.1.0", ws, env);
  return { home, ws, install, releases, first, exited, env };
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
    const cell = await ranCell(port, token, "kept.jsnb", "const answer = 6 * 7;\nanswer");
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
    // the outputs carried over the restart come back with the old version too
    const run = await lastRun(port, token, "kept.jsnb", cell);
    expect(run).toMatchObject({ status: "ok", restored: true });
    expect(JSON.stringify(run?.outputs)).toContain("42");
    expect(await handOvers(ws)).toEqual([]);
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

const handOverName = /^update-outputs-[0-9a-f]{16}\.json$/u;

/** The hand-over files in `ws`'s `.jsnb/` now. */
const handOvers = async (ws: string): Promise<string[]> =>
  (await readdir(join(ws, ".jsnb"))).filter((name) => handOverName.test(name));

/** Reads each hand-over file the moment it shows in `ws`'s `.jsnb/` (the restart's daemon deletes them once it
 * listens): `stop` answers their text and mode by name. */
function catchHandOvers(ws: string) {
  const caught = new Map<string, { text: string; mode: number }>();
  const watch = { on: true };
  const watching = (async () => {
    while (watch.on) {
      for (const name of await handOvers(ws).catch(() => [])) {
        if (caught.has(name)) continue;
        const path = join(ws, ".jsnb", name);
        const read = await Promise.all([readFile(path, "utf8"), lstat(path)]).catch(
          () => undefined,
        );
        if (read !== undefined && read[0] !== "")
          caught.set(name, { text: read[0], mode: read[1].mode & 0o777 });
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  })();
  return {
    stop: async () => {
      watch.on = false;
      await watching;
      return caught;
    },
  };
}

/** Adds a server cell that runs `source` and waits for its run to end; its id. */
async function ranCell(port: number, token: string, notebook: string, source: string) {
  const added = await call(port, token, "cell.add", {
    notebook,
    type: "server",
    source,
    run: true,
  });
  const cell = (added.cell as { id: string }).id;
  await expect
    .poll(async () => (await lastRun(port, token, notebook, cell))?.status, { timeout: 30_000 })
    .toBe("ok");
  return cell;
}

type Run = { status: string; restored?: true; outputs: unknown[] };

/** The cell's last run (cell.outputs), null when it has none. */
const lastRun = async (port: number, token: string, notebook: string, cell: string) =>
  (await call(port, token, "cell.outputs", { notebook, cell })).execution as Run | null;

/** Waits for `notebook` to be open on the daemon at `port`. */
const openOn = (port: number, token: string, notebook: string) =>
  expect
    .poll(() => call(port, token, "notebook.get", { notebook }).catch(() => ({})), {
      timeout: 15_000,
    })
    .toMatchObject({ notebook: { path: notebook } });

const stopped = async (pid: number) => {
  process.kill(pid, "SIGTERM");
  await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false);
};

describe("outputs over Restart to Update", () => {
  const secret = "supersecretvalue1";

  it("shows each cell's last outputs again, as saved ones, the notebook file untouched and secrets masked", async () => {
    const { ws, releases, first, exited } = await setUp({
      settings: { "secrets.showInOutputs": true },
      files: { ".env": `SECRET_KEY=${secret}\n` },
    });
    const { port, token } = first;
    await call(port, token, "notebook.create", { path: "demo.jsnb" });
    const answer = await ranCell(port, token, "demo.jsnb", "const answer = 6 * 7;\nanswer");
    const printed = await ranCell(port, token, "demo.jsnb", "console.log('key', env.SECRET_KEY)");
    const edited = await ranCell(port, token, "demo.jsnb", "'before'");
    await call(port, token, "cell.update", {
      notebook: "demo.jsnb",
      cell: edited,
      source: "'after'",
    });
    await call(port, token, "notebook.save", { notebook: "demo.jsnb" });
    const before = await readFile(join(ws, "demo.jsnb"));
    await releases.publish({ version: "0.2.0", links });
    await call(port, token, "update.install");
    const caught = catchHandOvers(ws);
    expect(await call(port, token, "update.restart", {})).toEqual({ version: "0.2.0" });
    expect(await exited).toBe(5);
    const next = await nextDaemon(ws, first.pid);
    await openOn(port, token, "demo.jsnb");
    const restored = await lastRun(port, token, "demo.jsnb", answer);
    expect(restored).toMatchObject({ status: "ok", restored: true });
    expect(JSON.stringify(restored?.outputs)).toContain("42");
    expect(
      await call(port, token, "cell.get", { notebook: "demo.jsnb", cell: answer }),
    ).toMatchObject({
      cell: { status: "idle" },
    });
    const masked = JSON.stringify(await lastRun(port, token, "demo.jsnb", printed));
    expect(masked).toContain("key ***");
    // ran other code than the cell holds: no output to give back
    expect(await lastRun(port, token, "demo.jsnb", edited)).toBeNull();
    const files = [...(await caught.stop()).values()];
    expect(files).toHaveLength(1);
    expect(files[0]?.mode).toBe(0o600);
    expect(files[0]?.text).toContain("key ***");
    expect(files[0]?.text).not.toContain(secret);
    expect(await handOvers(ws)).toEqual([]);
    const after = await readFile(join(ws, "demo.jsnb"));
    expect(after.equals(before)).toBe(true);
    expect(after.toString("utf8")).not.toContain('"outputs"');
    await stopped(next.pid);
  });

  it("drops the output of a cell the file changed, and applies none at an ordinary start", async () => {
    const { ws, install, releases, first, exited, env } = await setUp();
    const { port, token } = first;
    await call(port, token, "notebook.create", { path: "demo.jsnb" });
    const kept = await ranCell(port, token, "demo.jsnb", "'same'");
    const changed = await ranCell(port, token, "demo.jsnb", "'before'");
    await releases.publish({ version: "0.2.0", links });
    await call(port, token, "update.install");
    const caught = catchHandOvers(ws);
    await call(port, token, "update.restart", {});
    expect(await exited).toBe(5);
    const next = await nextDaemon(ws, first.pid);
    await openOn(port, token, "demo.jsnb");
    expect(await lastRun(port, token, "demo.jsnb", changed)).toMatchObject({ restored: true });
    const [[name, handOver] = ["", { text: "" }]] = [...(await caught.stop())];
    await stopped(next.pid);
    const later = { ...env, NIMBO_CLI_ENTRY: install.cliEntry("0.2.0") };
    const plant = async () => {
      await writeFile(join(ws, ".jsnb", name), handOver.text, { mode: 0o600 });
      await writeFile(join(ws, ".jsnb", "update-outputs-0123456789abcdef.json"), "{");
    };

    // an ordinary start: the hand-over is stale, deleted and not applied
    await plant();
    const ordinary = await startDaemon(install.dataDir, "0.2.0", ws, later);
    expect(await handOvers(ws)).toEqual([]);
    const at = ordinary.file;
    await call(at.port, at.token, "notebook.open", { path: "demo.jsnb" });
    expect(await lastRun(at.port, at.token, "demo.jsnb", kept)).toBeNull();
    await stopped(at.pid);

    // a restart's start after the file changed one cell: that cell gets nothing
    const text = await readFile(join(ws, "demo.jsnb"), "utf8");
    expect(text).toContain("'before'");
    await writeFile(join(ws, "demo.jsnb"), text.replace("'before'", "'after'"));
    await plant();
    const restarted = await startDaemon(install.dataDir, "0.2.0", ws, {
      ...later,
      NIMBO_UPDATE_OPEN: JSON.stringify(["demo.jsnb"]),
    });
    expect(await handOvers(ws)).toEqual([]);
    const again = restarted.file;
    await openOn(again.port, again.token, "demo.jsnb");
    expect(await lastRun(again.port, again.token, "demo.jsnb", kept)).toMatchObject({
      status: "ok",
      restored: true,
    });
    expect(await lastRun(again.port, again.token, "demo.jsnb", changed)).toBeNull();
    await stopped(again.pid);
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
    const { install, releases, first } = await setUp({
      signed: { signer: owner, links: built.links },
    });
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
