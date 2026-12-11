// Node-only helpers shared by the CLI and the MCP server (the `./node` export, kept out of the page's bundle).
export type { StartFailure } from "./daemonErrors.js";
export { DaemonStartFailed, ServerFileUnreadable } from "./daemonErrors.js";
export { endSilent, isOwnDaemon } from "./daemonProcess.js";
export { silentDaemon } from "./frozen.js";
export { isAlive, readServerFile, serverFilePath } from "./serverFile.js";
export { stderrFile } from "./startFolder.js";
export { sweepStartFolders } from "./sweep.js";
export type { UiArguments } from "./ui.js";
export { daemonUiArguments, uiVariable } from "./ui.js";
