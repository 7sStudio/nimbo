import {
  ArrowRightLeft,
  FileDiff,
  House,
  RefreshCw,
  RotateCcw,
  Save,
  ScrollText,
  Undo2,
  X,
} from "@lucide/vue";
import type { Component } from "vue";

const byCommand: Record<string, Component> = {
  "kernel.restart": RotateCcw,
  "notebook.reload": RefreshCw,
  "ui.diff.open": FileDiff,
  "ui.home.open": House,
  "ui.kernelLog.open": ScrollText,
  "ui.packages.cancel": X,
  "ui.realm.takeOver": ArrowRightLeft,
};

/** The icon before the words of a banner's or a toast's button. Undo is one icon whichever command takes it back, and
 * a save is either tried again or written over the file. */
export function noticeIcon(action: {
  readonly label: string;
  readonly command: string;
  readonly args?: Record<string, unknown>;
}): Component | undefined {
  if (action.label === "Undo") return Undo2;
  if (action.command === "notebook.save") return action.args?.force === true ? Save : RefreshCw;
  return byCommand[action.command];
}
