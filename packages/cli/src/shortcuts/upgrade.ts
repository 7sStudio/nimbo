// `upgrade`: reads the release's manifest, installs the newer version beside the running one, points the launcher at
// it and removes the versions nothing runs from; a version a daemon still runs from stays until that daemon stops, and
// the workspaces it serves are named. The engine is @jsnb/install's, which the daemon's own updates use too. Only the
// installer's installs upgrade this way: Homebrew's and a checkout get the command that updates them.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { productName } from "@jsnb/core";
import type {
  FoundRelease,
  InstallRecord,
  Installation,
  Installer,
  InstallStep,
  Sweep,
} from "@jsnb/install";
import {
  explained,
  installerOf,
  installRelease,
  InstallBusy,
  isReleaseVersion,
  lockDirOf,
  lockHolder,
  planUpgrade,
  readPolicy,
  readRelease,
  recentDaemons,
  releasesBase,
  sweepLeftovers,
  sweepVersions,
  UpdatesTurnedOff,
  withLock,
} from "@jsnb/install";

import { Interrupted, InvalidArguments } from "../errors/cli.js";
import type { ExitCode } from "../errors/exit.js";
import { exitCodes } from "../errors/exit.js";
import { findOwnInstallation } from "../install/own.js";
import { writeHelp } from "../io/helpPage.js";
import type { Io } from "../io/io.js";
import { write } from "../io/io.js";
import type { Progress, Screen } from "../io/screen.js";
import { megabytes, shellWord, withScreen } from "../io/screen.js";
import type { Shortcut } from "./shortcut.js";
import { readShortcut, stringOf } from "./shortcut.js";

const run = promisify(execFile);

const help = `${productName} upgrade: upgrade to the latest release

Shows the installed and the available version, asks, then downloads the release for this machine, checks it
against the release's manifest, whose signature must verify, unpacks it beside the installed version and points
the command at it. A release whose signature does not verify, or older than the installed version when not asked
for by name, is refused and nothing changes. A version a daemon still runs from is kept until that daemon stops
(the workspaces to restart are named, and you can restart them now); every other old version is removed.

The app does the same from its page: with the update.mode setting at auto (the default) a running daemon checks
the releases after it starts and about once a day, downloads a newer release in the background and offers
Restart to Update; notify only checks and shows the notice; off never checks. A check fetches the release's
manifest.json and its signature and nothing else, and sends nothing about you, the workspace or a notebook; a
release refused there is said in the page and by ${productName} update status. ${productName} doctor says which
keys this build trusts; a build that trusts none verifies nothing.

Behind a proxy, the releases are fetched through HTTPS_PROXY (or HTTP_PROXY) unless NO_PROXY names the host, in
either case, trusting the system's certificates and NODE_EXTRA_CA_CERTS. An administrator turns updates off for
every user with { "updates": false } in /etc/${productName}/policy.json (/Library/Application Support/${productName}/
policy.json on macOS), which may also name a mirror ("releases"); NIMBO_UPDATES=off turns them off too.

Flags:
  --check           only say whether a newer release exists
  --version <v>     install release <v> (a downgrade or a repair too)
  -y, --yes         do not ask
  --json            print the outcome as JSON

NIMBO_INSTALL_BASE overrides the releases URL (an https URL, a file:// URL or a folder); it changes where the
files come from, never whether their signature must verify.
`;

type Kept = { readonly version: string; readonly workspaces: readonly string[] };

type Outcome = {
  readonly installed: string;
  readonly latest: string;
  readonly action: "current" | "available" | "installed";
  readonly removed: readonly string[];
  readonly kept: readonly Kept[];
  /** The key that signed the release's manifest; null when this build trusts no key and verified nothing. */
  readonly signedBy: string | null;
};

/** The versions kept because something runs from them, with the recent workspaces whose daemon that is. */
async function keptFor(io: Io, kept: ReadonlyMap<string, readonly number[]>): Promise<Kept[]> {
  const daemons = await recentDaemons(io.env);
  return [...kept].map(([version, pids]) => ({
    version,
    workspaces: daemons.filter((daemon) => pids.includes(daemon.pid)).map((daemon) => daemon.root),
  }));
}

async function showKept(screen: Screen, outcome: Outcome, home: string): Promise<void> {
  for (const { version, workspaces } of outcome.kept) {
    if (workspaces.length === 0) {
      await screen.callout("warn", `Kept ${version}: a process still runs from it.`, [
        `It is removed by the next ${productName} upgrade or ${productName} stop once nothing runs from it.`,
      ]);
      continue;
    }
    const count =
      workspaces.length === 1 ? "1 workspace" : `${String(workspaces.length)} workspaces`;
    await screen.callout(
      "warn",
      `Kept ${version}: ${count} still ${workspaces.length === 1 ? "runs" : "run"} it. Restart to use ${outcome.latest}:`,
    );
    for (const root of workspaces)
      await screen.command(
        `cd ${shellWord(root, home)} && ${productName} stop && ${productName} open`,
      );
  }
}

/** Stops each workspace's old daemon and starts the new version's in the background. */
async function restart(
  screen: Screen,
  io: Io,
  bin: string,
  roots: readonly string[],
): Promise<void> {
  for (const root of roots) {
    try {
      const options = { cwd: root, env: { ...io.env }, timeout: 60_000 };
      await run(bin, ["stop"], options);
      await run(bin, ["open", "--no-browser", "--background"], options);
      await screen.step("ok", "Restarted", screen.path(root));
    } catch {
      await screen.step("fail", "Could not restart", screen.path(root));
      await screen.command(
        `cd ${shellWord(root, io.env.HOME ?? "")} && ${productName} stop && ${productName} open`,
      );
    }
  }
  await screen.line(
    `  ${screen.dim(`The old version goes with the next ${productName} upgrade or ${productName} stop.`)}`,
  );
}

type Options = {
  readonly check: boolean;
  readonly version: string | undefined;
  readonly json: boolean;
  readonly yes: boolean;
};

async function intro(
  screen: Screen,
  installer: Installer,
  release: FoundRelease,
  base: string,
): Promise<void> {
  const { manifest, artefact, signedBy } = release;
  await screen.rows([
    ["Installed", installer.release.version],
    ["Available", `${screen.strong(manifest.version)}  ${screen.dim(`from ${base}`)}`],
    [
      "Signed",
      signedBy === null
        ? screen.dim("not verified: this build trusts no signing key")
        : `by key ${signedBy}`,
    ],
  ]);
  await screen.line();
  await screen.line(`This downloads ${artefact.file} (${megabytes(artefact.size)}),`);
  await screen.line(
    `installs it in ${screen.path(join(installer.dataDir, "versions", manifest.version))}`,
  );
  await screen.line(`and points ${screen.path(installer.record.bin)} at it.`);
  await screen.line();
}

/** Says each step of the engine's install as it happens: the download's bar, then one line per step. */
function stepsOn(screen: Screen, version: string) {
  let bar: Progress | undefined;
  return {
    onProgress: (received: number) => {
      bar?.update(received);
    },
    onStep: async (step: InstallStep) => {
      if (step.kind === "download") bar = screen.progress("Downloading", step.size);
      else if (step.kind === "downloaded") {
        await bar?.end("ok", "Downloaded", `${step.file}, ${megabytes(step.size)}`);
        bar = undefined;
      } else if (step.kind === "verified")
        await screen.step("ok", "Checksum verified", "SHA-256 and size match the release");
      else if (step.kind === "unpacked")
        await screen.step("ok", "Unpacked", screen.path(step.path));
      else if (step.kind === "inUse" || step.kind === "reused")
        await screen.step("ok", `${version} is installed already and in use; kept as it is`);
      else if (step.kind === "linked")
        await screen.step(
          "ok",
          "Linked",
          `${screen.path(step.bin)} ${screen.mark("arrow")} ${version}`,
        );
      else await screen.step("ok", "Removed", step.version);
    },
    /** A download that failed ends its bar first. */
    failed: async () => {
      if (bar === undefined) return;
      await (screen.signal.aborted
        ? bar.end("fail", "Cancelled", "nothing was changed")
        : bar.end("fail", "Download failed"));
      bar = undefined;
    },
  };
}

/** Installs the release found, after a yes, under the lock: download, check, unpack, link, sweep. */
async function install(
  screen: Screen,
  io: Io,
  installer: Installer,
  found: FoundRelease,
  base: string,
): Promise<Sweep | undefined> {
  const { dataDir } = installer;
  const busy = await lockHolder(dataDir);
  if (busy !== undefined) throw new InstallBusy({ ...busy, lock: lockDirOf(dataDir) });
  await intro(screen, installer, found, base);
  if (
    !(await screen.confirm(`Install ${productName} ${found.manifest.version}?`, { default: true }))
  ) {
    await screen.line("Nothing was changed.");
    return undefined;
  }
  const steps = stepsOn(screen, found.manifest.version);
  try {
    return await installRelease(installer, found, {
      signal: screen.signal,
      env: io.env,
      onProgress: steps.onProgress,
      onStep: steps.onStep,
    });
  } catch (error) {
    await steps.failed();
    throw error;
  }
}

async function upgrade(
  screen: Screen,
  io: Io,
  installation: Installation,
  options: Options,
): Promise<Outcome> {
  const installer = installerOf(installation);
  const { release, dataDir } = installer;
  const policy = readPolicy(io.env);
  if (policy.off !== undefined) throw new UpdatesTurnedOff(policy.off);
  const base = releasesBase(io.env, installation, policy);
  const found = await readRelease(base, options.version, release.target, release.version, {
    env: io.env,
  });
  const plan = planUpgrade(release.version, found.manifest.version, options.version !== undefined);
  const facts = {
    installed: release.version,
    latest: found.manifest.version,
    signedBy: found.signedBy,
  };
  const nothing = { removed: [], kept: [] };
  if (options.check) {
    return { ...facts, action: plan.kind === "current" ? "current" : "available", ...nothing };
  }
  const sweep =
    plan.kind === "current"
      ? await withLock(dataDir, async () => {
          await sweepLeftovers(dataDir);
          return sweepVersions(dataDir, release.version);
        })
      : await install(screen, io, installer, found, base);
  if (sweep === undefined) return { ...facts, action: "available", ...nothing };
  const action = plan.kind === "current" ? "current" : "installed";
  return { ...facts, action, removed: sweep.removed, kept: await keptFor(io, sweep.kept) };
}

async function human(screen: Screen, io: Io, record: InstallRecord | undefined, outcome: Outcome) {
  const name = productName;
  if (outcome.action === "current") {
    await screen.step("ok", `${name} ${outcome.installed} is the latest release.`);
  } else if (outcome.action === "available") {
    await screen.step(
      "info",
      `${name} ${outcome.latest} is available`,
      `you have ${outcome.installed}`,
    );
    await screen.command(`${name} upgrade`, "installs it");
  } else {
    await screen.line();
    await screen.callout("ok", `${name} ${outcome.latest} is installed; ${name} now runs it.`);
  }
  if (outcome.kept.length > 0) await screen.line();
  if (outcome.kept.length === 0) return;
  await showKept(screen, outcome, io.env.HOME ?? "");
  const roots = outcome.kept.flatMap((kept) => kept.workspaces);
  if (record === undefined || roots.length === 0) return;
  if (
    await screen.confirm(`Restart ${roots.length === 1 ? "it" : "them"} now?`, { default: false })
  ) {
    await restart(screen, io, record.bin, roots);
  }
}

async function runUpgrade(argv: readonly string[], io: Io): Promise<ExitCode> {
  const args = readShortcut(
    "upgrade",
    argv,
    { check: { type: "boolean" }, version: { type: "string" } },
    { min: 0, max: 0 },
  );
  if (args.help) {
    await writeHelp(io, "stdout", help);
    return exitCodes.ok;
  }
  const asked = stringOf(args.values.version)?.replace(/^v/u, "");
  if (asked !== undefined && !isReleaseVersion(asked)) {
    throw new InvalidArguments(
      { argument: "--version", command: "upgrade" },
      `${JSON.stringify(asked)} is not a version such as 0.2.0.`,
    );
  }
  const options = {
    check: args.values.check === true,
    version: asked,
    json: args.json,
    yes: args.values.yes === true,
  };
  const installation = await findOwnInstallation();
  return withScreen(io, "upgrade", options, async (screen) => {
    let outcome: Outcome;
    try {
      outcome = await upgrade(screen, io, installation, options);
    } catch (error) {
      if (screen.signal.aborted) throw new Interrupted({ command: "upgrade" });
      throw explained(error, "The upgrade");
    }
    if (options.json) await write(io.stdout, `${JSON.stringify(outcome)}\n`);
    else await human(screen, io, installation.record, outcome);
    return exitCodes.ok;
  });
}

export const upgradeShortcut: Shortcut = {
  name: "upgrade",
  summary: `upgrade to the latest ${productName} release`,
  help,
  run: runUpgrade,
};
