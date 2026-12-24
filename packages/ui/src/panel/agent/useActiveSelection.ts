// The code selection the next prompt is about: the one the user pinned, else the live one until it is dismissed.
import type { AgentSelection } from "@jsnb/core";
import { computed } from "vue";

import { selectionKey } from "../../agent/cellMeta";
import { useAgentStore } from "../../store/agent";
import type { EditorSelection } from "../../store/fold";
import { useUiStore } from "../../store/ui";

export function toAgentSelection(
  sel: EditorSelection | null | undefined,
): AgentSelection | undefined {
  if (sel === null || sel === undefined) return undefined;
  return {
    cell: sel.cell,
    startLine: sel.startLine,
    endLine: sel.endLine,
    startCol: sel.startCol,
    endCol: sel.endCol,
    text: sel.text,
  };
}

export function useActiveSelection() {
  const agent = useAgentStore();
  const ui = useUiStore();

  const active = computed<{
    readonly selection: EditorSelection;
    readonly pinned: boolean;
    readonly key: string;
  } | null>(() => {
    const pinned = agent.pinnedSelection;
    if (pinned !== null) return { selection: pinned, pinned: true, key: selectionKey(pinned) };
    const live = ui.editorSelection;
    if (live === null) return null;
    const key = selectionKey(live);
    return key === agent.dismissedSelectionKey ? null : { selection: live, pinned: false, key };
  });

  function dismiss(): void {
    const current = active.value;
    if (current === null) return;
    if (current.pinned) agent.clearPinnedSelection();
    else agent.dismissSelection(current.key);
  }

  return { active, dismiss };
}
