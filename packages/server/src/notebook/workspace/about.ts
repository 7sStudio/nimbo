// app.about: which nimbo this daemon is, on which Nodes and platform, how and where it was installed, the release signing
// keys it trusts, and the licence files it ships.
import { release, type } from "node:os";

import type { About } from "@jsnb/core";
import { apiVersion, productCommit, productDate, productName } from "@jsnb/core";
import { buildSigning } from "@jsnb/install";

import { noticesIn } from "../../files/update/notices.js";
import type { OwnInstall } from "../../files/update/own.js";

export async function aboutOf(own: OwnInstall, kernelsNode: () => Promise<string>): Promise<About> {
  return {
    product: productName,
    version: own.version,
    commit: own.installation.release?.commit ?? productCommit,
    date: productDate,
    apiVersion,
    node: { daemon: process.versions.node, kernels: await kernelsNode() },
    platform: `${process.platform}-${process.arch}`,
    os: `${type()} ${release()}`,
    install: { kind: own.installation.method, location: own.location },
    notices: noticesIn(own.location),
    signing: buildSigning(),
  };
}
