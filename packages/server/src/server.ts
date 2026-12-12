// startServer: one daemon for a workspace folder, in this process. It prepares `.nimbo/`, refuses
// to start beside a live daemon (a stale server.json is removed), listens on 127.0.0.1, writes server.json (0600) once
// the socket listens, and stops cleanly: notebooks closed, sockets and the listener closed, server.json removed.
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";

import { createAgentService } from "./agent/service.js";
import type { Dispatch } from "./commands/dispatch.js";
import { createDispatch } from "./commands/dispatch.js";
import { createCommandTable } from "./commands/table.js";
import { createEventBus } from "./events/bus.js";
import { DaemonRunning, liveDaemon } from "./files/existingDaemon.js";
import { openDaemonLog } from "./files/logs/logger.js";
import { removeLeftovers } from "./files/notebooks/scan.js";
import { createAgentView } from "./notebook/secrets/agentView.js";
import { openSecretsMeta } from "./files/secrets/meta.js";
import { createDaemonRedactor } from "./files/secrets/redactor.js";
import { openTrust } from "./files/secrets/trust.js";
import { pageEndpoints } from "./endpoints.js";
import { createServerFile, readServerFile, removeServerFile } from "./files/serverFile.js";
import { prepareJsnbDir, resolveWorkspace } from "./files/workspaceDir.js";
import { startHttp } from "./http/server.js";
import { listExamples, trackTutorial } from "./notebook/workspace/examples.js";
import { createFolders } from "./notebook/workspace/folders.js";
import { openWorkspace } from "./notebook/workspace/workspace.js";
import type { ServerOptions } from "./options.js";
import { resolveOptions } from "./options.js";
import { serverVersion } from "./files/version.js";
import { watchRoot } from "./rootWatch.js";
import { createStopper } from "./stopper.js";
import { aboutOf } from "./notebook/workspace/about.js";
import { createUpdateChecker } from "./notebook/workspace/updates.js";

export type RunningServer = {
  readonly port: number;
  /** The bearer token of this start (32 random bytes, base64url). */
  readonly token: string;
  /** `http://127.0.0.1:<port>`. */
  readonly url: string;
  readonly startedAt: string;
  /** The workspace folder, resolved. */
  readonly workspace: string;
  /** The clean stop of `workspace.stop`; idempotent. */
  readonly stop: () => Promise<void>;
  /** Settles once the daemon has stopped, whoever asked. */
  readonly closed: Promise<void>;
};

/** Starts a daemon for `options.workspace`; resolves once it listens and server.json is written. */
export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const resolved = resolveOptions(options);
  const root = await resolveWorkspace(resolve(resolved.workspace));
  const jsnb = await prepareJsnbDir(root);
  const existing = await liveDaemon(jsnb.serverFile, root);
  if (existing)
    throw new DaemonRunning({ workspace: root, pid: existing.pid, port: existing.port });
  await removeLeftovers(root);
  const token = resolved.token ?? randomBytes(32).toString("base64url");
  // the page cookie's value: 32 random bytes of its own per start, never the token, never in server.json
  const pageKey = randomBytes(32).toString("base64url");
  const secretsMeta = openSecretsMeta(jsnb.dir, openTrust(resolved.userConfigDir, root));
  const redactor = createDaemonRedactor(join(root, ".env"), [token, pageKey], {
    meta: secretsMeta,
  });
  const daemonLog = openDaemonLog({
    folder: jsnb.logs,
    level: resolved.logLevel,
    redact: redactor.view("log"),
    maxBytes: resolved.logMaxBytes,
    ...(resolved.logToStderr ? { echo: process.stderr } : {}),
  });
  // The monitor leaves Node's own crash and exit unchanged.
  const crashed = (error: Error, origin: string): void => {
    daemonLog.logger.fatal({ err: error, origin }, "the daemon crashed");
  };
  process.on("uncaughtExceptionMonitor", crashed);
  const closeLog = (): void => {
    process.off("uncaughtExceptionMonitor", crashed);
    daemonLog.close();
  };
  const startedAt = resolved.now().toISOString();
  const log = daemonLog.logger;
  const stopper = createStopper();
  try {
    // the workspace, the command table and the HTTP server, wired to one stopper
    const bus = createEventBus(resolved.now);
    const listening = { port: 0 }; // the routes' port, read once the socket listens
    const workspace = await openWorkspace({
      facts: { root, serverVersion, pid: process.pid, startedAt },
      jsnb,
      userConfigDir: resolved.userConfigDir,
      bus,
      log,
      redactor,
      secretsMeta,
      pageCredentials: { token, pageKey },
      ids: resolved.ids,
      now: resolved.now,
      port: () => listening.port,
      kernelEntry: resolved.kernelEntry,
      installTimeoutMs: resolved.installTimeoutMs,
      requestTimeoutMs: resolved.requestTimeoutMs,
      moveCheckMs: resolved.rootCheckMs,
    });
    const requestStop = (): void => void stopper.stop();
    const about = () =>
      aboutOf(async () => (await workspace.info()).nodeVersion, resolved.cliEntry);
    const updates = createUpdateChecker({
      readSettings: workspace.settings.current,
      now: resolved.now,
      ...(resolved.cliEntry === undefined ? {} : { modulePath: resolved.cliEntry }),
    });
    // Open folder's service: this daemon's folder and how it starts another folder's daemon (its own entry and options)
    const folders = createFolders({
      root,
      launch: {
        entry: resolved.daemonEntry,
        uiDir: resolved.uiDir,
        userConfigDir: resolved.userConfigDir,
        logLevel: resolved.logLevel,
      },
      notebooks: workspace.notebooks,
      now: resolved.now,
      log,
    });
    const tutorial = trackTutorial({
      dir: jsnb.dir,
      listen: bus.listen,
      lessons: async () => (await listExamples()).filter((each) => each.kind === "tutorial"),
      warn: (message, error) => {
        log.warn({ err: error }, message);
      },
    });
    const agentView = createAgentView(redactor);
    let dispatchRef: Dispatch | null = null;
    const agent = createAgentService({
      workspace,
      bus,
      log,
      now: resolved.now,
      dispatch: () => {
        if (dispatchRef === null) throw new Error("Daemon dispatcher is not ready.");
        return dispatchRef;
      },
    });
    const services = {
      workspace,
      bus,
      folders,
      tutorial,
      requestStop,
      agentView,
      about,
      updateCheck: updates.check,
      agent,
    };
    const table = createCommandTable(services);
    const dispatch = createDispatch(table, log, agentView.filter);
    dispatchRef = dispatch;
    const { uiDir, routeTimeoutMs, bundleTimeoutMs } = resolved;
    const pages = pageEndpoints(workspace, jsnb, { uiDir, routeTimeoutMs, bundleTimeoutMs, log });
    const http = await startHttp({
      port: resolved.port,
      token,
      pageKey,
      dispatch,
      pages,
      log,
    }).catch(async (error: unknown) => {
      await Promise.all([workspace.close(), tutorial.close()]);
      throw error;
    });
    listening.port = http.port;
    const owner = { pid: process.pid, startedAt };

    // server.json once the socket listens; DaemonRunning when another daemon's file got there first
    const { port } = http;
    // Home's recent folders note this one (a failure is logged, never the start's), before server.json says the daemon
    // is there: from then on a caller may signal it.
    await folders.rememberOwn();
    const content = { ...owner, port, token, version: serverVersion, root };
    if (!(await createServerFile(jsnb.serverFile, content))) {
      await Promise.all([http.close(), workspace.close(), tutorial.close()]);
      const other = await readServerFile(jsnb.serverFile); // the winner's: read, never judged or removed here
      throw new DaemonRunning({ workspace: root, pid: other?.pid ?? 0, port: other?.port ?? 0 });
    }
    const clearWatch = watchRoot({
      root,
      everyMs: resolved.rootCheckMs,
      log,
      stop: () => stopper.stop(),
    });
    // the stop sequence; each step runs even when an earlier one failed, which is logged
    const shutdown = async (): Promise<void> => {
      const steps: readonly (readonly [string, () => Promise<void>])[] = [
        [
          "stop running agent turns",
          () => {
            agent.close();
            return Promise.resolve();
          },
        ],
        ["close the notebooks", () => workspace.close()],
        ["write the tutorial's progress", () => tutorial.close()],
        ["close the sockets and the listener", () => http.close()],
        ["remove server.json", () => removeServerFile(jsnb.serverFile, owner)],
      ];
      for (const [step, run] of steps) {
        await run().catch((error: unknown) => {
          log.error({ err: error }, `the daemon could not ${step} while stopping`);
        });
      }
      log.info({}, "the daemon stopped");
      closeLog();
    };
    stopper.arm(() => {
      clearWatch();
      return shutdown();
    });
    const url = `http://127.0.0.1:${String(port)}`;
    log.info({ url, workspace: root }, "the daemon is listening");
    return {
      port,
      token,
      url,
      startedAt,
      workspace: root,
      stop: stopper.stop,
      closed: stopper.closed,
    };
  } catch (error) {
    closeLog();
    throw error;
  }
}
