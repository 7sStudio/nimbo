// app.about: which nimbo this daemon is, on which Nodes and platform.
import { release, type } from "node:os";

import type { About } from "@jsnb/core";
import { apiVersion, productCommit, productDate, productName, productVersion } from "@jsnb/core";

export async function aboutOf(kernelsNode: () => Promise<string>): Promise<About> {
  return {
    product: productName,
    version: productVersion,
    commit: productCommit,
    date: productDate,
    apiVersion,
    node: { daemon: process.versions.node, kernels: await kernelsNode() },
    platform: `${process.platform}-${process.arch}`,
    os: `${type()} ${release()}`,
  };
}
