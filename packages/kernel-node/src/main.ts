// The kernel child's entry: the daemon forks this file with the child config as argv[2]. The watchdog
// starts first, so from here on no death of the daemon leaves this process running, a spinning cell's included; a
// watchdog that cannot start is a notice in the kernel log, and the kernel starts without it.
import { createModuleVersions } from "./builtins/moduleVersions.js";
import { registerWorkspaceHooks } from "./builtins/workspaceHooks.js";
import { startKernel } from "./child.js";
import { startWatchdog } from "./watchdog.js";

startWatchdog(process, (line) => process.stderr.write(`${line}\n`));
const moduleVersions = createModuleVersions(process.cwd());
registerWorkspaceHooks(process.cwd(), moduleVersions);
void startKernel(process, { moduleVersions }); // the kernel lives on its listeners; a failed warm-up is logged and `ready` still sent
