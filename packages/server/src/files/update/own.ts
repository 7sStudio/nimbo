// Which nimbo this daemon is: the CLI that started it names its package folder (NIMBO_CLI_ENTRY, `<app>/dist/main.js`),
// whose release.json and the folders around it say how it was installed; without that entry, the server package's own
// place in a release (`<app>/node_modules/@jsnb/server`) or a checkout (`<repo>/packages/server`) says it.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { productVersion } from "@jsnb/core";
import type { Installation } from "@jsnb/install";
import { findInstallation } from "@jsnb/install";

export type OwnInstall = {
  readonly installation: Installation;
  /** The version this daemon runs: its release's, else the product's. */
  readonly version: string;
  /** The version's folder, or the checkout's root. */
  readonly location: string;
  /** The CLI entry that started this daemon, when one did. */
  readonly cliEntry: string | undefined;
};

/** The server package's folder, three levels above this module (src/files/update/ and dist/files/update/ alike). */
const serverDir = (): string => fileURLToPath(new URL("../../..", import.meta.url));

/** The CLI's package folder: the entry's, else the app folder a release deploys the server into, else a checkout's
 * packages/cli beside the server. */
function appDirOf(cliEntry: string | undefined): string {
  if (cliEntry !== undefined) return dirname(dirname(cliEntry));
  const app = resolve(serverDir(), "../../..");
  return existsSync(join(app, "release.json")) ? app : resolve(serverDir(), "../cli");
}

export async function findOwnInstall(cliEntry: string | undefined): Promise<OwnInstall> {
  const installation = await findInstallation(appDirOf(cliEntry));
  return {
    installation,
    version: installation.release?.version ?? productVersion,
    location: installation.versionDir ?? resolve(installation.appDir, "../.."),
    cliEntry,
  };
}
