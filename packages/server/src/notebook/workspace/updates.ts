// The app's own updates while the daemon runs, as VS Code's: a check soon after the start and then about once a day
// under update.mode (off never checks, notify says what it found, auto also downloads and installs it), a manual check,
// the install beside the running version (@jsnb/install's engine, the one `nimbo upgrade` runs), and the plan of a
// restart onto it, which the server carries out once its answer is sent. Every change is one update.state event on
// the workspace stream; the status is the daemon's, so it is the same in every tab and survives a reload.
//
// A background check or install that fails on the network is logged and leaves the state as it was (offline is
// normal); one the person asked for fails with its reason. A release refused (its signature does not verify, it is older
// than the running version, its download is not the one its manifest pins) is never quiet: the state is failed with the
// refusal, wherever it was found, since it means the release host may be compromised. The releases' address is the
// administrator's policy's, else NIMBO_INSTALL_BASE in the daemon's own environment, else the build's, never a setting;
// a check fetches manifest.json and its signature and nothing else, and carries nothing about the user. Where the
// administrator turned updates off, the state says so and nothing is fetched. After a restart onto an update, the
// versions nothing runs from any more are removed once the old daemon has gone.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import type { UpdateMode, UpdateState, UpdateStatus } from "@jsnb/core";
import { JsnbError, productName } from "@jsnb/core";
import type { FoundRelease, Installer, UpdatePolicy, VersionPaths } from "@jsnb/install";
import {
  buildSigning,
  explained,
  installerOf,
  installRelease,
  isInstalled,
  launcherTarget,
  planUpgrade,
  readPolicy,
  readRelease,
  recentDaemons,
  ReleaseRefused,
  releasesBase,
  sweepLeftovers,
  sweepVersions,
  turnedOffText,
  updateCommand,
  UpdatesTurnedOff,
  versionPaths,
  versionsRunning,
  withLock,
} from "@jsnb/install";

import type { EventBus } from "../../events/bus.js";
import { workspaceStream } from "../../events/bus.js";
import type { Log } from "../../events/log.js";
import type { OwnInstall } from "../../files/update/own.js";

const run = promisify(execFile);

type Env = Readonly<Record<string, string | undefined>>;

/** Cells run or wait to run: a restart would end them, so it asks first. */
class RunsInProgress extends JsnbError {
  declare readonly data: { readonly running: readonly { notebook: string; cell: string }[] };
  constructor(running: readonly { notebook: string; cell: string }[]) {
    super({
      name: "RunsInProgress",
      message: `${String(running.length)} ${running.length === 1 ? "cell is" : "cells are"} running; a restart would stop ${running.length === 1 ? "it" : "them"}. Restart anyway with force, or wait for the runs to end.`,
      data: { running },
    });
  }
}

/** update.install or update.restart where this nimbo is not updated in place, or nothing waits to be installed. */
class UpdateUnavailable extends JsnbError {
  declare readonly data: { readonly state: string };
  constructor(state: string, message: string) {
    super({ name: "UpdateUnavailable", message, data: { state } });
  }
}

/** What a restart starts: the installed version's files, from the running one. */
export type RestartPlan = {
  readonly version: string;
  readonly from: string;
  readonly paths: VersionPaths;
};

export type UpdateService = {
  readonly status: () => UpdateStatus;
  /** A check the person asked for: its failure is thrown, after the state says it. */
  readonly check: () => Promise<UpdateStatus>;
  readonly install: () => Promise<UpdateStatus>;
  /** The restart's plan, checked: the installed version answers, and no cell runs unless `force`. */
  readonly planRestart: (force: boolean) => Promise<RestartPlan>;
  /** The restart did not happen after all (the new version did not start): the state says why. */
  readonly restartFailed: (version: string, reason: string) => void;
  readonly close: () => void;
};

export type UpdateOptions = {
  readonly own: OwnInstall;
  /** The daemon's environment: NIMBO_INSTALL_BASE, and HOME and XDG_CONFIG_HOME for the other workspaces. */
  readonly env: Env;
  readonly root: string;
  readonly bus: EventBus;
  readonly log: Log;
  readonly now: () => Date;
  readonly mode: () => UpdateMode;
  /** The cells running or queued in the open notebooks. */
  readonly running: () => Promise<readonly { notebook: string; cell: string }[]>;
  /** How long after the start the first check waits; default 10 s. */
  readonly firstCheckMs?: number;
  /** The time between background checks; default a day. */
  readonly everyMs?: number;
  /** The update that started this daemon (`from`), or the one whose start failed and left this one running. */
  readonly startedBy?: {
    readonly from?: string;
    readonly failed?: { readonly version: string; readonly reason: string };
  };
  /** The administrator's policy file; the system's own place but in tests. */
  readonly policyFile?: string;
  /** How often a daemon started by an update looks whether the old version's daemon has gone; default 1 s. */
  readonly sweepPollMs?: number;
};

const day = 24 * 60 * 60 * 1000;

/** The release's own fields an offered state carries. */
const offered = (found: FoundRelease) => ({
  version: found.manifest.version,
  ...(found.manifest.date === undefined ? {} : { date: found.manifest.date }),
  ...(found.manifest.notes === undefined ? {} : { notes: found.manifest.notes }),
  signedBy: found.signedBy,
});

const signing = buildSigning();

/** A failure's words for the state: our install errors say what failed and what to do. */
const reasonOf = (error: unknown): string => explained(error, "The update").message;

/** Why this nimbo is not updated in place, and the command that updates it; undefined for the installer's. */
function notApplicable(own: OwnInstall): UpdateState | undefined {
  const { installation } = own;
  if (installation.method === "installer" && installation.dataDir !== undefined) return undefined;
  const reasons = {
    source: "This nimbo runs from a source checkout.",
    homebrew: "This nimbo was installed with Homebrew, which updates it.",
    tarball: "This nimbo was unpacked by hand, not by the installer.",
    installer: "The installer's record of this nimbo is missing.",
  } as const;
  return {
    state: "notApplicable",
    install: installation.method,
    reason: reasons[installation.method],
    command: updateCommand(installation),
  };
}

export function createUpdates(options: UpdateOptions): UpdateService {
  const { own, bus, log } = options;
  const elsewhere = notApplicable(own);
  const installer: Installer | undefined =
    elsewhere === undefined ? installerOf(own.installation) : undefined;
  const failedAtStart = options.startedBy?.failed;
  let state: UpdateState =
    elsewhere ??
    (failedAtStart === undefined
      ? { state: "idle" }
      : {
          state: "failed",
          retry: "restart",
          version: failedAtStart.version,
          reason: `${productName} ${failedAtStart.version} did not start: ${failedAtStart.reason.replace(/[.\s]*$/u, "")}. ${productName} ${own.version} runs again.`,
        });
  let checkedAt: string | null = null;
  let behind: UpdateStatus["behind"] = [];
  let found: FoundRelease | undefined;
  let checking: Promise<FoundRelease | undefined> | undefined;
  let installing: Promise<void> | undefined;
  /** Aborts a background install when update.mode stops allowing it. */
  let background: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastProgress = 0;

  const policy = (): UpdatePolicy => readPolicy(options.env, options.policyFile);
  /** The administrator's switch, when it is off: it stands above every other state but notApplicable. */
  const turnedOff = (): UpdateState | undefined => {
    if (elsewhere !== undefined) return undefined;
    const off = policy().off;
    return off === undefined
      ? undefined
      : { state: "disabled", reason: turnedOffText(off), by: off.by };
  };
  const refuseWhenOff = (): void => {
    const off = elsewhere === undefined ? policy().off : undefined;
    if (off !== undefined) throw new UpdatesTurnedOff(off);
  };

  const status = (): UpdateStatus => ({
    current: own.version,
    mode: options.mode(),
    update: turnedOff() ?? state,
    checkedAt,
    behind,
    ...(options.startedBy?.from === undefined ? {} : { updatedFrom: options.startedBy.from }),
    signing,
  });
  const announce = (): void => {
    bus.emit(workspaceStream, "update.state", status());
  };
  const set = (next: UpdateState): void => {
    state = next;
    announce();
  };

  /** The other workspaces whose daemon runs an older version than `version`. */
  const behindOf = async (version: string): Promise<UpdateStatus["behind"]> =>
    (await recentDaemons(options.env).catch(() => []))
      .filter((daemon) => daemon.root !== options.root && daemon.version !== version)
      .map((daemon) => ({ root: daemon.root, version: daemon.version }));

  /** Reads the latest release and says what it means here; undefined when this nimbo is current. */
  async function readLatest(): Promise<FoundRelease | undefined> {
    if (installer === undefined) return undefined;
    const base = releasesBase(options.env, own.installation, policy());
    const latest = await readRelease(base, undefined, installer.release.target, own.version, {
      env: options.env,
    });
    checkedAt = options.now().toISOString();
    return planUpgrade(own.version, latest.manifest.version, false).kind === "install"
      ? latest
      : undefined;
  }

  /** The state a check's answer leads to: ready when that version is installed already, else available. */
  async function settleOn(latest: FoundRelease | undefined): Promise<void> {
    found = latest;
    if (latest === undefined || installer === undefined) {
      set({ state: "idle" });
      return;
    }
    if (isInstalled(installer.dataDir, latest.manifest.version)) {
      behind = await behindOf(latest.manifest.version);
      set({ state: "ready", ...offered(latest) });
      return;
    }
    set({ state: "available", ...offered(latest) });
  }

  /** The state of a release refused, wherever it was found: never quiet, and logged. */
  function refusedState(error: ReleaseRefused, retry: "check" | "install", version?: string): void {
    log.warn({ err: error, refusal: error.refusal }, "an update was refused");
    set({
      state: "failed",
      retry,
      reason: reasonOf(error),
      refused: true,
      ...(version === undefined ? {} : { version }),
    });
  }

  /** One check at a time; `asked` says whether a failure is the person's to see. A ready update stays ready while a
   * check runs, and only a newer release replaces it. */
  async function check(asked: boolean): Promise<void> {
    if (installer === undefined || turnedOff() !== undefined) return;
    if (installing !== undefined || state.state === "restarting") return;
    const before = state;
    const ready = before.state === "ready" ? before : undefined;
    if (checking === undefined) {
      if (ready === undefined) set({ state: "checking" });
      checking = readLatest().finally(() => {
        checking = undefined;
      });
    }
    let latest: FoundRelease | undefined;
    try {
      latest = await checking;
    } catch (error) {
      if (error instanceof ReleaseRefused) {
        refusedState(error, "check");
        if (asked) throw error;
        return;
      }
      if (!asked) log.info({ err: error }, "the background check for an update failed");
      if (!asked || ready !== undefined) {
        set(before.state === "checking" ? { state: "idle" } : before);
        if (asked) throw explained(error, "The check for an update");
        return;
      }
      set({ state: "failed", retry: "check", reason: reasonOf(error) });
      throw explained(error, "The check for an update");
    }
    if (
      ready !== undefined &&
      (latest === undefined || latest.manifest.version === ready.version)
    ) {
      if (state !== ready) set(ready);
      return;
    }
    await settleOn(latest);
    if (options.mode() === "auto" && state.state === "available") void installInBackground();
  }

  /** Downloads and installs `release`; the states follow each step. */
  async function installFound(release: FoundRelease, signal?: AbortSignal): Promise<void> {
    if (installer === undefined) return;
    const fields = offered(release);
    lastProgress = 0;
    set({ state: "downloading", ...fields, received: 0, total: release.artefact.size });
    await installRelease(installer, release, {
      ...(signal === undefined ? {} : { signal }),
      env: options.env,
      keep: [own.version],
      reuse: true,
      command: `${productName} daemon update (${options.root})`,
      onProgress: (received, total) => {
        // at most a few events a second, and the last one always
        const at = Date.now();
        if (received < total && at - lastProgress < 200) return;
        lastProgress = at;
        set({ state: "downloading", ...fields, received, total });
      },
      onStep: (step) => {
        if (step.kind === "downloaded" || step.kind === "reused" || step.kind === "inUse")
          set({ state: "installing", ...fields });
      },
    });
    behind = await behindOf(release.manifest.version);
    set({ state: "ready", ...fields });
  }

  /** One install at a time, the person's or the background's. */
  function startInstall(release: FoundRelease, signal?: AbortSignal): Promise<void> {
    installing ??= installFound(release, signal).finally(() => {
      installing = undefined;
    });
    return installing;
  }

  async function installInBackground(): Promise<void> {
    if (found === undefined || installing !== undefined) return;
    const release = found;
    background = new AbortController();
    try {
      await startInstall(release, background.signal);
    } catch (error) {
      if (error instanceof ReleaseRefused) {
        refusedState(error, "install", release.manifest.version);
        return;
      }
      log.info({ err: error }, "the background install of an update failed");
      // the notice stays: the person may start the download, which reports a failure
      set({ state: "available", ...offered(release) });
    } finally {
      background = undefined;
    }
  }

  /** Background checks: the first soon after the start, then every `everyMs`; none while update.mode is off. */
  function schedule(delay: number): void {
    clearTimeout(timer);
    timer = undefined;
    if (installer === undefined || options.mode() === "off") return;
    timer = setTimeout(() => {
      void check(false).finally(() => {
        schedule(options.everyMs ?? day);
      });
    }, delay);
    timer.unref();
  }

  const offModeChange = bus.listen((event) => {
    if (event.type !== "settings.changed" || event.data.key !== "update.mode") return;
    const mode = options.mode();
    if (mode !== "auto") background?.abort(new DOMException("update.mode changed", "AbortError"));
    schedule(options.firstCheckMs ?? 10_000);
    announce();
    if (mode === "auto" && state.state === "available") void installInBackground();
  });
  schedule(options.firstCheckMs ?? 10_000);

  /** After a restart onto this version from `from`: once no process runs from `from` (its daemon has handed over and
   * ended; a minute at most), the versions nothing runs from go. Skipped when the launcher points elsewhere or another
   * install holds the lock. */
  let closed = false;
  async function sweepOld(from: string): Promise<void> {
    if (installer === undefined) return;
    const { dataDir, record } = installer;
    const current = join(versionPaths(dataDir, own.version).dir, "bin", productName);
    if ((await launcherTarget(record.bin)) !== current) return;
    for (let waited = 0; waited < 60_000 && !closed; waited += pollMs) {
      const running = await versionsRunning(dataDir);
      if (running !== undefined && !running.has(from)) break;
      await new Promise((resolve) => setTimeout(resolve, pollMs).unref());
    }
    if (closed) return;
    const swept = await withLock(
      dataDir,
      async () => {
        await sweepLeftovers(dataDir);
        return sweepVersions(dataDir, own.version, [own.version]);
      },
      { waitMs: 0, command: `${productName} daemon update (${options.root})` },
    );
    if (swept.removed.length > 0) log.info({ removed: swept.removed }, "old versions were removed");
  }
  const pollMs = options.sweepPollMs ?? 1_000;
  const from = options.startedBy?.from;
  if (from !== undefined)
    void sweepOld(from).catch((error: unknown) => {
      log.info({ err: error }, "the old versions were not removed");
    });

  async function install(): Promise<UpdateStatus> {
    refuseWhenOff();
    if (installer === undefined || elsewhere !== undefined)
      throw new UpdateUnavailable(
        "notApplicable",
        elsewhere?.state === "notApplicable"
          ? `${elsewhere.reason} Update it with: ${elsewhere.command}`
          : `This ${productName} is not updated in place.`,
      );
    if (installing !== undefined) {
      await installing.catch(() => undefined);
      if (state.state === "ready") return status();
    }
    if (state.state === "ready") return status();
    if (found === undefined) await check(true);
    const release = found;
    if (release === undefined) return status();
    try {
      await startInstall(release);
    } catch (error) {
      if (error instanceof ReleaseRefused) {
        refusedState(error, "install", release.manifest.version);
        throw error;
      }
      set({
        state: "failed",
        retry: "install",
        version: release.manifest.version,
        reason: reasonOf(error),
      });
      throw explained(error, "The update");
    }
    return status();
  }

  /** The cells that would stop: running or waiting in an open notebook. */
  async function planRestart(force: boolean): Promise<RestartPlan> {
    refuseWhenOff();
    if (installer === undefined || state.state === "notApplicable")
      throw new UpdateUnavailable("notApplicable", `This ${productName} is not updated in place.`);
    const version =
      state.state === "ready" || (state.state === "failed" && state.retry === "restart")
        ? state.version
        : undefined;
    if (version === undefined || !isInstalled(installer.dataDir, version))
      throw new UpdateUnavailable(
        state.state,
        `No update is installed and waiting for a restart; ${productName} ${own.version} is the one installed.`,
      );
    const paths = versionPaths(installer.dataDir, version);
    for (const path of [paths.node, paths.cli, paths.daemon, paths.ui]) {
      if (!existsSync(path))
        throw new UpdateUnavailable(
          state.state,
          `${productName} ${version} is incomplete (${path} is missing); run ${productName} upgrade --version ${version} to repair it.`,
        );
    }
    // the new version must run before this one stops
    try {
      const { stdout } = await run(paths.node, [paths.cli, "--version"], { timeout: 30_000 });
      if (!stdout.includes(version)) throw new Error(`it says ${stdout.trim()}`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      set({
        state: "failed",
        retry: "restart",
        version,
        reason: `${productName} ${version} does not run: ${reason}`,
      });
      throw new UpdateUnavailable("failed", `${productName} ${version} does not run: ${reason}`);
    }
    if (!force) {
      const running = await options.running();
      if (running.length > 0) throw new RunsInProgress(running);
    }
    const offer = state.state === "ready" ? state : { version };
    set({ ...offer, state: "restarting", version });
    return { version, from: own.version, paths };
  }

  return {
    status,
    check: async () => {
      if (elsewhere !== undefined) return status();
      refuseWhenOff();
      if (state.state === "restarting") return status();
      await check(true);
      return status();
    },
    install,
    planRestart,
    restartFailed: (version, reason) => {
      set({ state: "failed", retry: "restart", version, reason });
    },
    close: () => {
      clearTimeout(timer);
      closed = true;
      offModeChange();
      background?.abort(new DOMException("the daemon stops", "AbortError"));
    },
  };
}
