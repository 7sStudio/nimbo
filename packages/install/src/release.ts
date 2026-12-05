// The update engine `nimbo upgrade` and the daemon share: where the releases are, the release a manifest offers for
// this machine, and its install beside the running version under the data folder's lock: the tarball downloaded,
// checked against the manifest's size and SHA-256, unpacked into `versions/<version>`, the launcher pointed at it, and
// the versions nothing runs from removed. Only the installer's installs update this way; Homebrew's, a tarball unpacked
// by hand and a checkout get the command that updates them instead.
import { existsSync } from "node:fs";
import { join } from "node:path";

import { JsnbError, productName, productSigningKeys } from "@jsnb/core";

import { InstallFailed } from "./errors.js";
import type { InstallRecord, Installation, Method, Release } from "./installation.js";
import type { Sweep } from "./local.js";
import {
  installedVersions,
  pointLauncher,
  sweepLeftovers,
  sweepVersions,
  unpackVersion,
  versionsDirOf,
  versionsRunning,
} from "./local.js";
import { withLock } from "./lock.js";
import type { Artefact, FetchOptions, Manifest } from "./manifest.js";
import {
  fetchBytes,
  parseManifest,
  releaseFolder,
  ReleaseMissing,
  verifyArtefact,
} from "./manifest.js";
import type { UpdatePolicy } from "./policy.js";
import { releaseRefused, signatureName, verifyRelease } from "./signature.js";

/** An install the installer made: the parts an update needs. */
export type Installer = {
  readonly release: Release;
  readonly dataDir: string;
  readonly record: InstallRecord;
};

/** A release found at the releases base: its folder, its manifest and this machine's tarball in it. */
export type FoundRelease = {
  readonly folder: string;
  readonly manifest: Manifest;
  readonly artefact: Artefact;
  /** The key id that signed the manifest; null when this build trusts no key and verified nothing. */
  readonly signedBy: string | null;
};

type Env = Readonly<Record<string, string | undefined>>;

/** The releases base: the administrator's when the policy fixes one, else NIMBO_INSTALL_BASE when set, else the one
 * the build points at. */
export const releasesBase = (
  env: Env,
  installation: Installation,
  policy: UpdatePolicy,
): string => {
  if (policy.releases !== undefined) return policy.releases.url;
  const base = env.NIMBO_INSTALL_BASE ?? "";
  return base === "" ? (installation.release?.releases ?? "") : base;
};

/** How an install the installer did not make is updated, said as the end of a sentence. */
export const howOf = (method: Method): string =>
  method === "homebrew"
    ? "with Homebrew"
    : method === "source"
      ? "from a source checkout"
      : "from a tarball, not by the installer";

/** The command that updates an install the installer did not make. */
export function updateCommand(installation: Installation): string {
  if (installation.method === "homebrew") return `brew upgrade ${productName}`;
  if (installation.method === "source") return "git pull && pnpm install && pnpm run build";
  const releases = installation.release?.releases ?? "";
  return `curl -fsSL ${releases}/latest/download/install.sh | sh`;
}

/** The install is not the installer's: the command that updates it instead. */
export class UpgradeElsewhere extends JsnbError {
  declare readonly data: {
    readonly method: string;
    readonly how: string;
    readonly command: string;
  };
  constructor(data: { readonly method: string; readonly how: string; readonly command: string }) {
    super({
      name: "UpgradeElsewhere",
      message:
        data.command === ""
          ? `This ${productName} runs from a source checkout: there is nothing to uninstall; delete the checkout when you no longer need it.`
          : `This ${productName} was installed ${data.how}; use: ${data.command}`,
      data,
    });
  }
}

/** The installer's parts of `installation`, or UpgradeElsewhere naming the command that updates it. */
export function installerOf(installation: Installation): Installer {
  const { release, dataDir, record } = installation;
  if (installation.method === "installer" && release && dataDir !== undefined && record) {
    return { release, dataDir, record };
  }
  throw new UpgradeElsewhere({
    method: installation.method,
    how: howOf(installation.method),
    command: updateCommand(installation),
  });
}

/** This target's tarball in the manifest, named as a release names it. */
function artefactOf(manifest: Manifest, target: string): Artefact {
  const artefact = manifest.targets[target];
  if (artefact === undefined) {
    throw new InstallFailed({
      what: `${productName} ${manifest.version} has no build for ${target}.`,
      todo: "Pick another release with --version.",
    });
  }
  if (artefact.file !== `${productName}-${manifest.version}-${target}.tar.gz`) {
    throw new InstallFailed({
      what: `The manifest names an unexpected file: ${artefact.file}.`,
      todo: "The release looks wrong; report it.",
    });
  }
  return artefact;
}

/** The releases readRelease accepted: installRelease installs no other. */
const accepted = new WeakSet<FoundRelease>();

/** The signature file beside a manifest, or undefined when there is none. */
async function signatureAt(url: string, options: FetchOptions): Promise<Uint8Array | undefined> {
  try {
    return await fetchBytes(url, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.env === undefined ? {} : { env: options.env }),
    });
  } catch (error) {
    if (error instanceof ReleaseMissing) return undefined;
    throw error;
  }
}

/**
 * The manifest of the release asked for (or the latest), its signature verified against the keys this build trusts
 * before it is parsed, then checked against what was asked: `installed` is the version running now, which the latest
 * may not be older than.
 */
export async function readRelease(
  base: string,
  version: string | undefined,
  target: string,
  installed: string,
  options: FetchOptions = {},
): Promise<FoundRelease> {
  const folder = releaseFolder(base, version);
  const url = `${folder}/manifest.json`;
  let manifest: Manifest;
  let signedBy: string | null;
  try {
    const document = await fetchBytes(url, options);
    const verdict = verifyRelease({
      document,
      signature: await signatureAt(`${folder}/${signatureName}`, options),
      keys: productSigningKeys,
      expected: { name: productName, version, installed },
    });
    if (verdict.kind === "refused") throw releaseRefused(verdict, url);
    signedBy = verdict.kind === "verified" ? verdict.key : null;
    manifest = parseManifest(document, url);
  } catch (error) {
    if (!(error instanceof ReleaseMissing)) throw error;
    throw version === undefined
      ? new InstallFailed({
          what: `No ${productName} release was found at ${base}.`,
          todo: "Check NIMBO_INSTALL_BASE, or try again later.",
        })
      : new InstallFailed({
          what: `${productName} ${version} does not exist.`,
          todo: `See the releases at ${base}, or run ${productName} upgrade without --version for the latest.`,
        });
  }
  if (version !== undefined && manifest.version !== version) {
    throw new InstallFailed({
      what: `The release folder for ${version} holds ${productName} ${manifest.version}.`,
      todo: "The release looks wrong; report it.",
    });
  }
  const found = { folder, manifest, artefact: artefactOf(manifest, target), signedBy };
  accepted.add(found);
  return found;
}

/** Whether `version` is unpacked whole in the data folder (its command is there). */
export const isInstalled = (dataDir: string, version: string): boolean =>
  existsSync(join(versionsDirOf(dataDir), version, "bin", productName));

/** What an install reports as it goes, in order; a failure throws instead. */
export type InstallStep =
  | { readonly kind: "download"; readonly file: string; readonly size: number }
  | { readonly kind: "downloaded"; readonly file: string; readonly size: number }
  | { readonly kind: "verified" }
  | { readonly kind: "unpacked"; readonly path: string }
  /** Installed already and in use: kept as it is, never unpacked over. */
  | { readonly kind: "inUse" }
  /** Installed already and whole: taken as it is (`reuse`). */
  | { readonly kind: "reused" }
  | { readonly kind: "linked"; readonly bin: string }
  | { readonly kind: "removed"; readonly version: string };

export type InstallOptions = {
  readonly signal?: AbortSignal;
  /** The environment whose proxy and NODE_EXTRA_CA_CERTS the download takes; the process's by default. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Bytes received so far and the tarball's size. */
  readonly onProgress?: (received: number, total: number) => void;
  readonly onStep?: (step: InstallStep) => Promise<void> | void;
  /** Versions the caller runs from itself, never removed by the sweep. */
  readonly keep?: readonly string[];
  /** A version already unpacked whole is taken as it is rather than downloaded again. */
  readonly reuse?: boolean;
  /** What the lock says holds it. */
  readonly command?: string;
};

/** Downloads, checks and unpacks the release, unless that version is installed and something runs from it (or, with
 * `reuse`, it is installed whole). */
async function unpackRelease(
  installer: Installer,
  found: FoundRelease,
  options: InstallOptions,
): Promise<void> {
  const { dataDir } = installer;
  const { folder, manifest, artefact } = found;
  const step = async (each: InstallStep) => {
    await options.onStep?.(each);
  };
  if (options.reuse === true && isInstalled(dataDir, manifest.version)) {
    await step({ kind: "reused" });
    return;
  }
  const running = await versionsRunning(dataDir);
  const already = (await installedVersions(dataDir)).includes(manifest.version);
  // A version some process runs from (or might: the processes could not be listed) is never unpacked over.
  if (already && (running === undefined || running.has(manifest.version))) {
    await step({ kind: "inUse" });
    return;
  }
  const url = `${folder}/${artefact.file}`;
  await step({ kind: "download", file: artefact.file, size: artefact.size });
  const tarball = await fetchBytes(url, {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.env === undefined ? {} : { env: options.env }),
    onProgress: (received) => {
      options.onProgress?.(received, artefact.size);
    },
  });
  await step({ kind: "downloaded", file: artefact.file, size: artefact.size });
  verifyArtefact(tarball, artefact, url);
  await step({ kind: "verified" });
  options.signal?.throwIfAborted();
  const top = artefact.file.replace(/\.tar\.gz$/u, "");
  await step({
    kind: "unpacked",
    path: await unpackVersion(dataDir, tarball, top, manifest.version),
  });
}

/**
 * Installs `found` beside the running version under the data folder's lock, which it does not wait for (a second
 * update at once stops with InstallBusy rather than install the same release again): leftovers of an interrupted
 * install swept, the release unpacked, the launcher pointed at it, and the versions nothing runs from removed.
 */
export function installRelease(
  installer: Installer,
  found: FoundRelease,
  options: InstallOptions = {},
): Promise<Sweep> {
  if (!accepted.has(found))
    return Promise.reject(
      new InstallFailed({
        what: `${productName} ${found.manifest.version} was not read by this ${productName}.`,
        todo: "The update looks wrong; report it.",
      }),
    );
  const { dataDir, record } = installer;
  const { version } = found.manifest;
  return withLock(
    dataDir,
    async () => {
      await sweepLeftovers(dataDir);
      await unpackRelease(installer, found, options);
      await pointLauncher(record.bin, join(versionsDirOf(dataDir), version, "bin", productName));
      await options.onStep?.({ kind: "linked", bin: record.bin });
      const swept = await sweepVersions(dataDir, version, options.keep);
      for (const removed of swept.removed)
        await options.onStep?.({ kind: "removed", version: removed });
      return swept;
    },
    { waitMs: 0, ...(options.command === undefined ? {} : { command: options.command }) },
  );
}

/** Points the launcher back at `version` (an update whose start failed), under the lock, waiting for it a moment. */
export async function pointBack(installer: Installer, version: string): Promise<void> {
  const { dataDir, record } = installer;
  if (!isInstalled(dataDir, version)) return;
  await withLock(dataDir, () =>
    pointLauncher(record.bin, join(versionsDirOf(dataDir), version, "bin", productName)),
  );
}

/** The files of an installed version a daemon is started from, as the release build lays them out. */
export type VersionPaths = {
  readonly dir: string;
  readonly node: string;
  /** The CLI's entry, `nimbo` itself. */
  readonly cli: string;
  readonly daemon: string;
  readonly ui: string;
};

export function versionPaths(dataDir: string, version: string): VersionPaths {
  const dir = join(versionsDirOf(dataDir), version);
  const app = join(dir, "app");
  return {
    dir,
    node: join(dir, "node", "bin", "node"),
    cli: join(app, "dist", "main.js"),
    daemon: join(app, "node_modules", "@jsnb", "server", "dist", "main.js"),
    ui: join(app, "node_modules", "@jsnb", "ui", "dist"),
  };
}
