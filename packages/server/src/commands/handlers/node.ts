// The node commands: the machine's Nodes and the kernels' one, choosing it for the workspace, pinning it in .nvmrc, the
// versions on offer and their install through the machine's version manager, with progress events.
import { nodeCancel, nodeInstall, nodeList, nodePin, nodeUse, nodeVersions } from "@jsnb/core";

import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { Services } from "../services.js";

export function nodeHandlers({ workspace }: Services): readonly Bound[] {
  const { nodes } = workspace;
  return [
    bind(nodeList, () => nodes.list()),
    bind(nodeUse, (choice) => nodes.use(choice)),
    bind(nodePin, ({ version }) => nodes.pin(version)),
    // a socket that closes takes its read of the index with it
    bind(nodeVersions, (_input, { peer }) => nodes.versions(peer?.closed)),
    bind(nodeInstall, ({ version }) => nodes.install(version)),
    bind(nodeCancel, () => Promise.resolve(nodes.cancel())),
  ];
}
