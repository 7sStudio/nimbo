// The daemon's update service over a real install and real tarballs served by a local HTTP server, which counts what
// it is asked: off never fetches, notify finds the release and waits, auto downloads and installs it, a forged
// checksum fails the install the person started, a background check offline stays silent but a release refused in the
// background does not, a ready update stays ready while later checks run, the administrator's switch turns everything
// off and its mirror is where releases are read, the installs the installer did not make are not applicable, and a
// restart is planned only once an update is installed and no cell runs. This build trusts no key: what a signature
// changes is proven on a build that trusts one, in the built daemon's tests.
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

import type { EventEnvelope, UpdateMode, UpdateStatus } from "@jsnb/core";
import type { FakeInstall, FakeRelease, ReleasesFolder } from "@jsnb/test-tools/releases";
import { installFake, releasesFolder } from "@jsnb/test-tools/releases";
import { afterEach, describe, expect, it } from "vitest";

import { workspaceStream, createEventBus } from "../../events/bus.js";
import { quiet } from "../../fixtures/workspace.js";
import { findOwnInstall } from "../../files/update/own.js";
import type { UpdateService } from "./updates.js";
import { createUpdates } from "./updates.js";

/** A package of this repository, its built dist beside its source. */
const packageDir = (name: string): string =>
  fileURLToPath(new URL(`../../../../${name}`, import.meta.url));

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Served = { readonly url: string; readonly asked: string[] };

/** The releases folder over HTTP, each path asked for noted. */
async function serve(folder: string): Promise<Served> {
  const asked: string[] = [];
  const server: Server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    asked.push(path);
    const file = normalize(join(folder, decodeURIComponent(path)));
    if (!file.startsWith(`${folder}/`) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-length": String(statSync(file).size) });
    createReadStream(file).pipe(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  );
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, asked };
}

type Harness = {
  readonly updates: UpdateService;
  readonly install: FakeInstall;
  readonly releases: ReleasesFolder;
  readonly served: Served;
  readonly events: UpdateStatus[];
  readonly setMode: (mode: UpdateMode) => void;
  readonly running: { notebook: string; cell: string }[];
  /** Resolves at the first update.state whose state is `state`. */
  readonly until: (state: UpdateStatus["update"]["state"]) => Promise<UpdateStatus>;
};

async function harness(options: {
  mode: UpdateMode;
  base?: string;
  firstCheckMs?: number;
  everyMs?: number;
  policy?: object;
  /** Published before the service starts, so its first check finds it. */
  release?: FakeRelease;
}): Promise<Harness> {
  const home = await mkdtemp(join(tmpdir(), "nimbo-updates-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const releases = await releasesFolder();
  cleanups.push(releases.remove);
  const served = await serve(releases.base);
  if (options.release !== undefined) await releases.publish(options.release);
  const install = await installFake(home, { version: "0.1.0" });
  const own = await findOwnInstall(install.cliEntry("0.1.0"));
  const bus = createEventBus(() => new Date());
  const events: UpdateStatus[] = [];
  const waiters: { state: string; resolve: (status: UpdateStatus) => void }[] = [];
  bus.subscribe({
    id: "test",
    deliver: (event: EventEnvelope) => {
      if (event.type !== "update.state") return;
      events.push(event.data);
      for (const waiter of waiters.splice(0)) {
        if (waiter.state === event.data.update.state) waiter.resolve(event.data);
        else waiters.push(waiter);
      }
    },
  });
  let mode = options.mode;
  const running: { notebook: string; cell: string }[] = [];
  const policyFile = join(home, "policy.json");
  if (options.policy !== undefined) await writeFile(policyFile, JSON.stringify(options.policy));
  const updates = createUpdates({
    own,
    policyFile,
    env: { NIMBO_INSTALL_BASE: options.base ?? served.url, HOME: home },
    root: join(home, "ws"),
    bus,
    log: quiet,
    now: () => new Date(),
    mode: () => mode,
    running: () => Promise.resolve(running),
    firstCheckMs: options.firstCheckMs ?? 60_000,
    ...(options.everyMs === undefined ? {} : { everyMs: options.everyMs }),
  });
  cleanups.push(() => {
    updates.close();
  });
  return {
    updates,
    install,
    releases,
    served,
    events,
    setMode: (next) => {
      mode = next;
      bus.emit(workspaceStream, "settings.changed", {
        key: "update.mode",
        value: next,
        source: "user",
      });
    },
    running,
    until: (state) =>
      new Promise((resolve) => {
        const seen = events.find((event) => event.update.state === state);
        if (seen !== undefined) resolve(seen);
        else waiters.push({ state, resolve });
      }),
  };
}

describe("update.mode off", () => {
  it("never fetches, and a check the person asks for still does", async () => {
    const h = await harness({ mode: "off", firstCheckMs: 10 });
    await h.releases.publish({ version: "0.2.0" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(h.served.asked).toEqual([]);
    expect(h.updates.status()).toMatchObject({
      current: "0.1.0",
      mode: "off",
      update: { state: "idle" },
    });
    const status = await h.updates.check();
    expect(status.update).toMatchObject({ state: "available", version: "0.2.0" });
    expect(h.served.asked).toEqual([
      "/latest/download/manifest.json",
      "/latest/download/manifest.json.sig",
    ]);
  });
});

describe("update.mode notify", () => {
  it("checks after the start, says what it found and downloads nothing", async () => {
    const h = await harness({
      mode: "notify",
      firstCheckMs: 10,
      release: { version: "0.2.0", notes: "https://example.invalid/v0.2.0" },
    });
    const found = await h.until("available");
    expect(found.update).toEqual({
      state: "available",
      version: "0.2.0",
      notes: "https://example.invalid/v0.2.0",
      signedBy: null,
    });
    expect(found.signing).toEqual({
      keys: [],
      summary: "verifies nothing: this build trusts no signing key",
    });
    expect(found.checkedAt).not.toBeNull();
    expect(h.served.asked).toEqual([
      "/latest/download/manifest.json",
      "/latest/download/manifest.json.sig",
    ]);
    // the person starts it: downloading with its bytes, installing, ready
    const done = await h.updates.install();
    expect(done.update).toMatchObject({ state: "ready", version: "0.2.0" });
    const states = h.events.map((event) => event.update.state);
    expect(states).toEqual(expect.arrayContaining(["downloading", "installing", "ready"]));
    const last = h.events.findLast((event) => event.update.state === "downloading");
    const progress = last?.update.state === "downloading" ? last.update : undefined;
    expect(progress?.total).toBeGreaterThan(0);
    expect(progress?.received).toBeLessThanOrEqual(progress?.total ?? 0);
    expect(existsSync(join(h.install.dataDir, "versions", "0.2.0", "bin", "nimbo"))).toBe(true);
  });
});

describe("update.mode auto", () => {
  it("downloads and installs what the check finds, then waits for a restart", async () => {
    const h = await harness({ mode: "auto", firstCheckMs: 10, release: { version: "0.2.0" } });
    const ready = await h.until("ready");
    expect(ready.update).toMatchObject({ state: "ready", version: "0.2.0" });
    expect(h.served.asked).toContain("/latest/download/manifest.json");
    expect(h.served.asked.some((path) => path.endsWith(".tar.gz"))).toBe(true);
  });

  it("turned on later installs the release already found", async () => {
    const h = await harness({ mode: "notify" });
    await h.releases.publish({ version: "0.2.0" });
    await h.updates.check();
    h.setMode("auto");
    expect((await h.until("ready")).update).toMatchObject({ version: "0.2.0" });
  });
});

describe("a download whose checksum is wrong", () => {
  it("fails the install the person started, with its reason, and installs nothing", async () => {
    const h = await harness({ mode: "notify" });
    await h.releases.publish({ version: "0.2.0" }, { sha256: "f".repeat(64) });
    await expect(h.updates.install()).rejects.toThrow(/does not match its checksum/u);
    const failed = h.updates.status().update;
    expect(failed).toMatchObject({ state: "failed", retry: "install", version: "0.2.0" });
    expect(failed.state === "failed" ? failed.reason : "").toMatch(/checksum/u);
    expect(existsSync(join(h.install.dataDir, "versions", "0.2.0"))).toBe(false);
  });
});

describe("a check offline", () => {
  it("stays silent in the background and says why when asked", async () => {
    const h = await harness({ mode: "notify", base: "http://127.0.0.1:9", firstCheckMs: 10 });
    await h.until("checking");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(h.updates.status().update).toEqual({ state: "idle" });
    expect(h.events.some((event) => event.update.state === "failed")).toBe(false);
    await expect(h.updates.check()).rejects.toThrow(/refused the connection \(ECONNREFUSED\)/u);
    expect(h.updates.status().update).toMatchObject({ state: "failed", retry: "check" });
  });
});

describe("a release refused in the background", () => {
  it("is never quiet: an older release offered as the latest fails the check, with the refusal", async () => {
    const h = await harness({ mode: "auto", firstCheckMs: 10, release: { version: "0.0.9" } });
    const failed = await h.until("failed");
    expect(failed.update).toMatchObject({ state: "failed", retry: "check", refused: true });
    expect(JSON.stringify(failed.update)).toContain("older than the installed 0.1.0");
    expect(h.served.asked.some((path) => path.endsWith(".tar.gz"))).toBe(false);
  });

  it("is never quiet: a tarball that is not the one its manifest pins fails the install, installing nothing", async () => {
    const h = await harness({ mode: "notify" });
    await h.releases.publish({ version: "0.2.0" }, { tarball: true });
    await h.updates.check();
    h.setMode("auto");
    const failed = await h.until("failed");
    expect(failed.update).toMatchObject({
      state: "failed",
      retry: "install",
      version: "0.2.0",
      refused: true,
    });
    expect(JSON.stringify(failed.update)).toContain("does not match its checksum");
    expect(existsSync(join(h.install.dataDir, "versions", "0.2.0"))).toBe(false);
  });
});

describe("a ready update", () => {
  it("stays ready while the daily check runs, and only a newer release replaces it", async () => {
    const h = await harness({ mode: "notify", firstCheckMs: 10, everyMs: 50 });
    await h.releases.publish({ version: "0.2.0" });
    await h.updates.install();
    const at = h.events.length;
    const asked = h.served.asked.length;
    await expect.poll(() => h.served.asked.length, { timeout: 5_000 }).toBeGreaterThan(asked + 1);
    expect(h.events.slice(at).map((event) => event.update.state)).not.toContain("checking");
    expect(h.updates.status().update).toMatchObject({ state: "ready", version: "0.2.0" });
    await h.releases.publish({ version: "0.3.0" });
    await expect
      .poll(() => h.updates.status().update, { timeout: 5_000 })
      .toMatchObject({ state: "available", version: "0.3.0" });
  });
});

describe("the administrator's switch", () => {
  it("turns updates off above every setting: nothing is fetched and every update is refused", async () => {
    const h = await harness({
      mode: "auto",
      firstCheckMs: 10,
      policy: { updates: false },
      release: { version: "0.2.0" },
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(h.served.asked).toEqual([]);
    const update = h.updates.status().update;
    expect(update).toMatchObject({ state: "disabled" });
    expect(update.state === "disabled" ? update.reason : "").toMatch(
      /^Updates are turned off by your administrator \(.*policy\.json\)\.$/u,
    );
    await expect(h.updates.check()).rejects.toMatchObject({ name: "UpdatesTurnedOff" });
    await expect(h.updates.install()).rejects.toMatchObject({ name: "UpdatesTurnedOff" });
    expect(h.served.asked).toEqual([]);
  });

  it("reads the releases from the mirror it names, whatever NIMBO_INSTALL_BASE says", async () => {
    const mirror = await releasesFolder();
    cleanups.push(mirror.remove);
    const served = await serve(mirror.base);
    await mirror.publish({ version: "0.4.0" });
    const h = await harness({
      mode: "notify",
      base: "http://127.0.0.1:9",
      policy: { releases: served.url },
    });
    expect((await h.updates.check()).update).toMatchObject({
      state: "available",
      version: "0.4.0",
    });
    expect(served.asked).toEqual([
      "/latest/download/manifest.json",
      "/latest/download/manifest.json.sig",
    ]);
  });

  it("turns updates off when its file cannot be read as a policy", async () => {
    const h = await harness({ mode: "notify", policy: ["not", "a", "policy"] });
    const update = h.updates.status().update;
    expect(update.state === "disabled" ? update.reason : "").toContain("is not JSON such as");
  });
});

describe("installs the installer did not make", () => {
  it("are not applicable, with the command that updates them, and fetch nothing", async () => {
    const source = createUpdates({
      own: await findOwnInstall(undefined),
      env: {},
      root: "/nowhere",
      bus: createEventBus(() => new Date()),
      log: quiet,
      now: () => new Date(),
      mode: () => "auto",
      running: () => Promise.resolve([]),
    });
    cleanups.push(() => {
      source.close();
    });
    expect(source.status().update).toMatchObject({
      state: "notApplicable",
      install: "source",
      command: "git pull && pnpm install && pnpm run build",
    });
    expect((await source.check()).update.state).toBe("notApplicable");
    await expect(source.install()).rejects.toMatchObject({ name: "UpdateUnavailable" });

    const cellar = await mkdtemp(join(tmpdir(), "nimbo-cellar-"));
    cleanups.push(() => rm(cellar, { recursive: true, force: true }));
    await mkdir(join(cellar, "app", "dist"), { recursive: true });
    await writeFile(join(cellar, "install-method"), "homebrew\n");
    await writeFile(
      join(cellar, "app", "release.json"),
      JSON.stringify({
        name: "nimbo",
        version: "0.1.0",
        commit: "a",
        target: "x",
        node: "26",
        releases: "https://example.invalid/releases",
      }),
    );
    const brew = createUpdates({
      own: await findOwnInstall(join(cellar, "app", "dist", "main.js")),
      env: {},
      root: "/nowhere",
      bus: createEventBus(() => new Date()),
      log: quiet,
      now: () => new Date(),
      mode: () => "auto",
      running: () => Promise.resolve([]),
    });
    cleanups.push(() => {
      brew.close();
    });
    expect(brew.status().update).toMatchObject({
      state: "notApplicable",
      install: "homebrew",
      command: "brew upgrade nimbo",
    });
  });
});

describe("a restart's plan", () => {
  it("waits for an installed update, asks first while cells run, and names the new version's files", async () => {
    const h = await harness({ mode: "notify" });
    await expect(h.updates.planRestart(false)).rejects.toMatchObject({ name: "UpdateUnavailable" });
    await h.releases.publish({
      version: "0.2.0",
      links: { server: packageDir("server"), ui: packageDir("ui") },
    });
    await h.updates.install();
    h.running.push({ notebook: "demo.jsnb", cell: "c_aaaaaa" });
    await expect(h.updates.planRestart(false)).rejects.toMatchObject({
      name: "RunsInProgress",
      data: { running: [{ notebook: "demo.jsnb", cell: "c_aaaaaa" }] },
    });
    const plan = await h.updates.planRestart(true);
    expect(plan).toMatchObject({ version: "0.2.0", from: "0.1.0" });
    expect(plan.paths.cli).toBe(
      join(h.install.dataDir, "versions", "0.2.0", "app", "dist", "main.js"),
    );
    expect(h.updates.status().update).toMatchObject({ state: "restarting", version: "0.2.0" });
  });
});
