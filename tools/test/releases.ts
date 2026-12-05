// Small releases for the update tests, in the release build's layout and a local releases folder in GitHub's (the
// installer's NIMBO_INSTALL_BASE takes a folder): `download/v<version>/manifest.json` and the tarball it describes,
// `latest/download/` the latest one's. A version holds bin/nimbo, node/bin/node (a link to the Node running the tests),
// app/release.json and app/dist/main.js (a CLI that answers --version); `links` adds app/node_modules/@jsnb/server and
// @jsnb/ui as links to the real built packages, so a daemon can run from it. Nothing is a mock of a package: the update
// engine downloads, checks and unpacks these as it would a real release.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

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

export type ReleasesFolder = {
  /** The folder to give as NIMBO_INSTALL_BASE. */
  readonly base: string;
  /** Builds `release` and makes it the latest; `sha256` forges the manifest's checksum. */
  readonly publish: (release: FakeRelease, forged?: { readonly sha256?: string }) => Promise<void>;
  readonly remove: () => Promise<void>;
};

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** A local releases folder, empty until a release is published. */
export async function releasesFolder(): Promise<ReleasesFolder> {
  const base = await mkdtemp(join(tmpdir(), "nimbo-releases-"));
  const publish = async (release: FakeRelease, forged: { readonly sha256?: string } = {}) => {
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
      await writeFile(join(folder, "manifest.json"), text);
      const latest = join(base, "latest", "download");
      await rm(latest, { recursive: true, force: true });
      await mkdir(latest, { recursive: true });
      await writeFile(join(latest, "manifest.json"), text);
      await copyFile(join(folder, file), join(latest, file));
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  };
  return { base, publish, remove: () => rm(base, { recursive: true, force: true }) };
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
