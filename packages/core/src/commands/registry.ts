// The command registry: every descriptor in a fixed order, with the lookups the surfaces use.
import {
  agentAcceptTurn,
  agentCancel,
  agentInstallMcp,
  agentModels,
  agentPrompt,
  agentProviders,
  agentReset,
  agentRevertTurn,
  agentState,
} from "./agent.js";
import { bridgeCall, bridgeEvents } from "./bridge.js";
import {
  cellAdd,
  cellBindings,
  cellCompare,
  cellDelete,
  cellFormat,
  cellGet,
  cellMarkReviewed,
  cellMove,
  cellOutputQuery,
  cellOutputs,
  cellOutputValue,
  cellRevert,
  cellRun,
  cellSnapshot,
  cellUpdate,
} from "./cell.js";
import type { AnyCommand } from "./define.js";
import { eventsSubscribe } from "./events.js";
import { examplesCopy, examplesList } from "./examples.js";
import { cacheClear } from "./cache.js";
import { appAbout, appUpdateCheck } from "./update.js";
import { gitDiff, gitInfo } from "./git.js";
import {
  kernelInterrupt,
  kernelLog,
  kernelRestart,
  kernelRoutes,
  kernelScope,
  kernelStatus,
} from "./kernel.js";
import {
  notebookClearOutputs,
  notebookClose,
  notebookCompareDisk,
  notebookCreate,
  notebookDelete,
  notebookErrors,
  notebookExport,
  notebookGet,
  notebookGraph,
  notebookOpen,
  notebookReload,
  notebookRename,
  notebookRun,
  notebookSave,
  notebookSummary,
} from "./notebook.js";
import { languageLsp, languageRename, notebookBridge, notebookDiagnostics } from "./language.js";
import {
  packagesAdd,
  packagesCancel,
  packagesList,
  packagesRemove,
  packagesSearch,
} from "./packages.js";
import { realmAttach, realmDetach, realmReport, realmRestart, realmStatus } from "./realm.js";
import { secretsAccept, secretsFlag, secretsList, secretsRemove, secretsSet } from "./secrets.js";
import {
  settingsFile,
  settingsGet,
  settingsSchemaCommand,
  settingsSet,
  settingsWriteFile,
} from "./settings.js";
import {
  keybindingsFile,
  keybindingsList,
  keybindingsReset,
  keybindingsRules,
  keybindingsSet,
  keybindingsWriteFile,
} from "./keybindings.js";
import {
  workspaceInfo,
  workspaceListFolders,
  workspaceOpen,
  workspaceRecentFolders,
  workspaceStop,
  workspaceUpload,
} from "./workspace.js";

/** Every command, by domain, with bridge.call last. */
export const commands: readonly AnyCommand[] = [
  workspaceInfo,
  workspaceStop,
  workspaceListFolders,
  workspaceRecentFolders,
  workspaceOpen,
  workspaceUpload,
  notebookCreate,
  notebookOpen,
  notebookGet,
  notebookSave,
  notebookReload,
  notebookCompareDisk,
  notebookClose,
  notebookDelete,
  notebookRename,
  notebookSummary,
  notebookRun,
  notebookClearOutputs,
  notebookErrors,
  notebookGraph,
  notebookExport,
  notebookDiagnostics,
  notebookBridge,
  bridgeEvents,
  cellAdd,
  cellGet,
  cellUpdate,
  cellRevert,
  cellMarkReviewed,
  cellMove,
  cellDelete,
  cellRun,
  cellOutputs,
  cellCompare,
  cellOutputValue,
  cellBindings,
  cellOutputQuery,
  cellSnapshot,
  cellFormat,
  kernelStatus,
  kernelInterrupt,
  kernelRestart,
  kernelScope,
  kernelLog,
  kernelRoutes,
  realmStatus,
  realmRestart,
  realmAttach,
  realmDetach,
  realmReport,
  packagesList,
  packagesAdd,
  packagesRemove,
  packagesCancel,
  packagesSearch,
  secretsList,
  secretsSet,
  secretsFlag,
  secretsAccept,
  secretsRemove,
  eventsSubscribe,
  settingsGet,
  settingsSet,
  settingsSchemaCommand,
  settingsFile,
  settingsWriteFile,
  keybindingsList,
  keybindingsSet,
  keybindingsReset,
  keybindingsRules,
  keybindingsFile,
  keybindingsWriteFile,
  examplesList,
  examplesCopy,
  cacheClear,
  appAbout,
  appUpdateCheck,
  gitInfo,
  gitDiff,
  languageLsp,
  languageRename,
  agentProviders,
  agentModels,
  agentState,
  agentPrompt,
  agentCancel,
  agentReset,
  agentRevertTurn,
  agentAcceptTurn,
  agentInstallMcp,
  bridgeCall,
];

export const commandNames: readonly string[] = commands.map((command) => command.name);

/** The descriptor of a name, or undefined. */
export function commandByName(name: string): AnyCommand | undefined {
  return commands.find((command) => command.name === name);
}

/** The commands the CLI and MCP surfaces expose: everything not tagged internal. */
export function publicCommands(): readonly AnyCommand[] {
  return commands.filter((command) => !command.tags.internal);
}
