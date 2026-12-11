// The hand-written shortcuts in order.
import { addShortcut } from "./add.js";
import { catShortcut } from "./cat.js";
import { checkShortcut } from "./check.js";
import { configShortcut } from "./config.js";
import { errorsShortcut } from "./errors.js";
import { exportShortcut } from "./export.js";
import { eventsShortcut } from "./events.js";
import { lsShortcut } from "./ls.js";
import { doctorShortcut } from "./doctor.js";
import { mcpShortcut } from "./mcp.js";
import { appShortcut, openShortcut } from "./open.js";
import { outputsShortcut } from "./outputs.js";
import { runShortcut } from "./run.js";
import { searchShortcut } from "./search.js";
import { serveShortcut } from "./serve.js";
import type { Shortcut } from "./shortcut.js";
import { statusShortcut } from "./status.js";
import { stopShortcut } from "./stop.js";
import { upgradeShortcut } from "./upgrade.js";

export const shortcuts: readonly Shortcut[] = [
  openShortcut,
  appShortcut,
  serveShortcut,
  stopShortcut,
  statusShortcut,
  lsShortcut,
  catShortcut,
  outputsShortcut,
  runShortcut,
  addShortcut,
  searchShortcut,
  errorsShortcut,
  exportShortcut,
  checkShortcut,
  eventsShortcut,
  configShortcut,
  mcpShortcut,
  doctorShortcut,
  upgradeShortcut,
];

/** The shortcut `nimbo <name>` runs, or undefined. */
export const shortcutNamed = (name: string): Shortcut | undefined =>
  name === "update" ? upgradeShortcut : shortcuts.find((shortcut) => shortcut.name === name);
