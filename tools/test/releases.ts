// Small releases for the update tests, in the release build's layout and a local releases folder in GitHub's (the
// installer's NIMBO_INSTALL_BASE takes a folder): `download/v<version>/manifest.json`, its signature
// `manifest.json.sig` when a key signs it, and the tarball it describes, `latest/download/` the latest one's. A version
// holds bin/nimbo, node/bin/node (a link to the Node running the tests), app/release.json and app/dist/main.js (a CLI
// that answers --version); `links` adds app/node_modules/@jsnb/server and @jsnb/ui as links to built packages, so a
// daemon can run from it: this repository's, or a trusting build's (`trustingBuild`), a copy of the built packages
// whose core is stamped with throwaway signing keys as a release build stamps its own, so its updater verifies
// signatures. Nothing is a mock of a package: the update engine downloads, verifies, checks and unpacks these as it
// would a real release.
import { execFile } from "node:child_process";
import type { KeyObject } from "node:crypto";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { SigningKey } from "@jsnb/core";
import { z } from "zod";

const run = promisify(execFile);

export const releaseTarget = `${process.platform}-${process.arch}`;

export type FakeRelease = {
  readonly version: string;
  /** Link the version's app to the real built server and UI, so its daemon runs. */
  readonly links?: { readonly server: string; readonly ui: string };
  /** A daemon entry that fails at once (a release whose daemon does not start). */
  readonly brokenDaemon?: boolean;
  readonly date?: string;
  readonly notes?: string;
};

/** The release's files as `version` lays them out, under `dir`. */
export async function writeVersionTree(dir: string, release: FakeRelease): Promise<void> {
  const app = join(dir, "app");
  await mkdir(join(dir, "bin"), { recursive: true });
  await mkdir(join(dir, "node", "bin"), { recursive: true });
  await mkdir(join(app, "dist"), { recursive: true });
  await symlink(process.execPath, join(dir, "node", "bin", "node"));
  const launcher = `#!/bin/sh\nroot=$(cd "$(dirname "$0")/.." && pwd -P)\nexec "$root/node/bin/node" "$root/app/dist/main.js" "$@"\n`;
  await writeFile(join(dir, "bin", "nimbo"), launcher);
  await chmod(join(dir, "bin", "nimbo"), 0o755);
  const facts = {
    name: "nimbo",
    version: release.version,
    commit: "abc1234",
    target: releaseTarget,
    node: process.versions.node,
    releases: "https://example.invalid/releases",
  };
  await writeFile(join(app, "release.json"), `${JSON.stringify(facts)}\n`);
  await writeFile(
    join(app, "dist", "main.js"),
    `process.stdout.write("nimbo ${release.version} (abc1234, installer, API 1)\\n");\n`,
  );
  if (release.links === undefined) return;
  const scope = join(app, "node_modules", "@jsnb");
  await mkdir(scope, { recursive: true });
  await symlink(release.links.ui, join(scope, "ui"));
  if (release.brokenDaemon !== true) {
    await symlink(release.links.server, join(scope, "server"));
    return;
  }
  await mkdir(join(scope, "server", "dist"), { recursive: true });
  await writeFile(
    join(scope, "server", "dist", "main.js"),
    `process.stderr.write(JSON.stringify({ name: "Broken", message: "this release's daemon does not start" }) + "\\n");\nprocess.exit(1);\n`,
  );
}

/** A throwaway Ed25519 key pair: the public key as a build trusts it, and the secret that signs. */
export type SigningPair = { readonly key: SigningKey; readonly secret: KeyObject };

/** A new key pair, its id as the release tools compute it (the first 8 bytes of the SHA-256 of the raw key). */
export function signingPair(): SigningPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  const id = createHash("sha256").update(der.subarray(12)).digest("hex").slice(0, 16);
  return { key: { id, key: der.toString("base64") }, secret: privateKey };
}

/** How a published release is made wrong, after it is signed. */
export type Forged = {
  /** The checksum the manifest pins in place of the tarball's. */
  readonly sha256?: string;
  /** Who signs: another pair than the folder's, or null for no signature at all. */
  readonly signer?: SigningPair | null;
  /** The manifest changed after it was signed. */
  readonly manifest?: boolean;
  /** The tarball changed after the manifest pinned it, its size kept. */
  readonly tarball?: boolean;
};

export type ReleasesFolder = {
  /** The folder to give as NIMBO_INSTALL_BASE. */
  readonly base: string;
  /** Builds `release`, signs its manifest with the folder's key when it has one, and makes it the latest. */
  readonly publish: (release: FakeRelease, forged?: Forged) => Promise<void>;
  readonly remove: () => Promise<void>;
};

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** The signature file of `document` by `pair`, as sign.mjs writes it. */
const signatureOf = (document: Uint8Array, pair: SigningPair): string =>
  `ed25519 ${pair.key.id} ${sign(null, document, pair.secret).toString("base64")}\n`;

/** A local releases folder, empty until a release is published; each release signed by `signer` when given. */
export async function releasesFolder(signer?: SigningPair): Promise<ReleasesFolder> {
  const base = await mkdtemp(join(tmpdir(), "nimbo-releases-"));
  const publish = async (release: FakeRelease, forged: Forged = {}) => {
    const stage = await mkdtemp(join(tmpdir(), "nimbo-stage-"));
    try {
      const top = `nimbo-${release.version}-${releaseTarget}`;
      await writeVersionTree(join(stage, top), release);
      const folder = join(base, "download", `v${release.version}`);
      await mkdir(folder, { recursive: true });
      const file = `${top}.tar.gz`;
      await run("tar", ["-czf", join(folder, file), "-C", stage, top], {
        env: { ...process.env, COPYFILE_DISABLE: "1" },
      });
      const bytes = new Uint8Array(await readFile(join(folder, file)));
      const manifest = {
        name: "nimbo",
        version: release.version,
        commit: "abc1234",
        published: new Date().toISOString().replace(/\.\d+Z$/u, "Z"),
        ...(release.date === undefined ? {} : { date: release.date }),
        ...(release.notes === undefined ? {} : { notes: release.notes }),
        targets: {
          [releaseTarget]: { file, size: bytes.byteLength, sha256: forged.sha256 ?? sha256(bytes) },
        },
      };
      const text = `${JSON.stringify(manifest, null, 2)}\n`;
      const by = forged.signer === undefined ? signer : (forged.signer ?? undefined);
      const signature =
        by === undefined ? undefined : signatureOf(new TextEncoder().encode(text), by);
      const written = forged.manifest === true ? text.replace('"abc1234"', '"evil123"') : text;
      if (forged.tarball === true) {
        const middle = Math.floor(bytes.byteLength / 2);
        bytes[middle] = (bytes[middle] ?? 0) ^ 0xff;
        await writeFile(join(folder, file), bytes);
      }
      const latest = join(base, "latest", "download");
      await rm(latest, { recursive: true, force: true });
      await mkdir(latest, { recursive: true });
      for (const dir of [folder, latest]) {
        await writeFile(join(dir, "manifest.json"), written);
        if (signature !== undefined) await writeFile(join(dir, "manifest.json.sig"), signature);
      }
      await copyFile(join(folder, file), join(latest, file));
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  };
  return { base, publish, remove: () => rm(base, { recursive: true, force: true }) };
}

const repo = fileURLToPath(new URL("../..", import.meta.url));

type Workspace = ReadonlyMap<string, string>;

/** This repository's packages, by name. */
async function workspacePackages(): Promise<Workspace> {
  const found = new Map<string, string>();
  for (const name of await readdir(join(repo, "packages"))) {
    const manifest = join(repo, "packages", name, "package.json");
    if (!existsSync(manifest)) continue;
    const parsed = PackageJson.parse(JSON.parse(readFileSync(manifest, "utf8")));
    found.set(parsed.name, join(repo, "packages", name));
  }
  return found;
}

const PackageJson = z.object({
  name: z.string(),
  files: z.array(z.string()).optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
});
type PackageJson = z.infer<typeof PackageJson>;

const dependenciesOf = (manifest: PackageJson): string[] =>
  Object.keys({
    ...manifest.dependencies,
    ...manifest.optionalDependencies,
    ...manifest.peerDependencies,
  });

/** The built packages a release's app would load: links to a copy of this repository's built server and UI whose core
 * trusts `keys`. Each of our packages is a copy of its package.json and dist (the rest of what it ships linked), with
 * a node_modules of its own: our packages as links to their copies, the others as links to the installed ones. */
export async function trustingBuild(
  dir: string,
  keys: readonly SigningKey[],
): Promise<{ readonly server: string; readonly ui: string }> {
  const ours = await workspacePackages();
  const copies = new Map<string, string>();
  const pending = ["@jsnb/server"];
  while (pending.length > 0) {
    const name = pending.pop() ?? "";
    if (copies.has(name)) continue;
    const source = ours.get(name);
    if (source === undefined) throw new Error(`${name} is not a package of this repository`);
    const copy = join(dir, ...name.split("/"));
    copies.set(name, copy);
    const manifest = PackageJson.parse(
      JSON.parse(await readFile(join(source, "package.json"), "utf8")),
    );
    await mkdir(join(copy, "node_modules"), { recursive: true });
    await copyFile(join(source, "package.json"), join(copy, "package.json"));
    for (const entry of manifest.files ?? ["dist"]) {
      if (entry.includes("*") || !existsSync(join(source, entry))) continue;
      if (entry === "dist") await cp(join(source, entry), join(copy, entry), { recursive: true });
      else await symlink(join(source, entry), join(copy, entry));
    }
    for (const dependency of dependenciesOf(manifest)) {
      const link = join(copy, "node_modules", ...dependency.split("/"));
      await mkdir(dirname(link), { recursive: true });
      const own = ours.get(dependency);
      if (own !== undefined) {
        // the UI is files the daemon serves, not modules it loads: the built one is taken as it is
        if (dependency === "@jsnb/ui") await symlink(own, link);
        else {
          pending.push(dependency);
          await symlink(join(dir, ...dependency.split("/")), link);
        }
        continue;
      }
      const installed = join(source, "node_modules", ...dependency.split("/"));
      if (existsSync(installed)) await symlink(realpathSync(installed), link);
    }
  }
  const product = join(dir, "@jsnb", "core", "dist", "product.js");
  const text = await readFile(product, "utf8");
  if (text.split("keys: []").length !== 2) throw new Error(`${product} has no single keys: []`);
  await writeFile(product, text.replace("keys: []", `keys: ${JSON.stringify(keys)}`));
  return { server: join(dir, "@jsnb", "server"), ui: join(repo, "packages", "ui") };
}

export type FakeInstall = {
  /** The installer's data folder (`versions/`, `install.json`). */
  readonly dataDir: string;
  /** The launcher link the installer made. */
  readonly bin: string;
  /** The CLI entry of the installed `version`, which names the install to the daemon (NIMBO_CLI_ENTRY). */
  readonly cliEntry: (version: string) => string;
};

/** An installer's install of `release` under `home`, as the installer leaves it: the version, the link, the record. */
export async function installFake(home: string, release: FakeRelease): Promise<FakeInstall> {
  const dataDir = join(home, "data", "nimbo");
  const bin = join(home, "bin", "nimbo");
  const dir = join(dataDir, "versions", release.version);
  await writeVersionTree(dir, release);
  await mkdir(join(home, "bin"), { recursive: true });
  await symlink(join(dir, "bin", "nimbo"), bin);
  const record = { method: "installer", bin, profiles: [], created: [] };
  await writeFile(join(dataDir, "install.json"), `${JSON.stringify(record)}\n`);
  return {
    dataDir,
    bin,
    cliEntry: (version) => join(dataDir, "versions", version, "app", "dist", "main.js"),
  };
}
