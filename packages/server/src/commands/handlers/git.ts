// Read-only git handlers: git.info and git.diff.
import { gitDiff, gitInfo } from "@jsnb/core";

import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { Services } from "../services.js";
import { gitDiffOf, gitInfoOf } from "../../notebook/workspace/git.js";

export function gitHandlers({ workspace }: Services): readonly Bound[] {
  return [
    bind(gitInfo, ({ notebook }) => gitInfoOf(workspace.facts.root, notebook)),
    bind(gitDiff, (input) => gitDiffOf(workspace, input)),
  ];
}
