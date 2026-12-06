// startServer: one daemon for a workspace folder, in this process. It prepares `.jsnb/`, refuses
// to start beside a live daemon (a stale server.json is removed), listens on 127.0.0.1, writes server.json (0600) once
// the socket listens, and stops cleanly: notebooks closed, sockets and the listener closed, server.json removed.
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";

import { createDispatch } from "./commands/dispatch.js";
import { createCommandTable } from "./commands/table.js";
import { createEventBus } from "./events/bus.js";
import { createFeedbackStore } from "./files/feedback/feedbackStore.js";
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
import { createFeedbackNotes } from "./notebook/workspace/feedbackNotes.js";
import { createFolders } from "./notebook/workspace/folders.js";
import { openWorkspace } from "./notebook/workspace/workspace.js";
import type { ServerOptions } from "./options.js";
import { resolveOptions } from "./options.js";
import { duckdbStatus, installDuckdb } from "./files/duckdb/duckdb.js";
import { serverVersion } from "./files/version.js";
import { watchRoot } from "./rootWatch.js";
import { createStopper } from "./stopper.js";
import { noticeFile } from "./files/update/notices.js";
import { findOwnInstall } from "./files/update/own.js";
import { aboutOf } from "./notebook/workspace/about.js";
import type { RestartPlan } from "./notebook/workspace/updates.js";
import { createUpdates } from "./notebook/workspace/updates.js";
import type { HandedOver } from "./restart.js";
import { handOver } from "./restart.js";
import { readCarried, writeCarried } from "./files/update/carriedOutputs.js";
import { carriedOf, savesOutputs } from "./notebook/session/fileForm.js";
import { installerOf, pointBack } from "@jsnb/install";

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
  /** After an update's restart: whether another daemon took this workspace over (the new version's, or this one's
   * again), and why the new one did not when it did not; undefined when the daemon just stopped. */
  readonly handedOver: () => HandedOver | undefined;
};

/** How long a restart waits for the outputs it carries to be written. */
const keepOutputsMs = 5_000;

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
  let restartPlan: RestartPlan | undefined;
  let openAtRestart: readonly string[] = [];
  let handed: HandedOver | undefined;
  try {
    const carried = await readCarried(jsnb.dir, resolved.reopen, log);
    const own = await findOwnInstall(resolved.cliEntry);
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
      ...(resolved.nodes === undefined ? {} : { nodes: resolved.nodes }),
      debugWindowsHeadless: resolved.debugWindowsHeadless,
      launcher: { node: process.execPath, entry: resolved.cliEntry },
      carried: carried.take,
    });
    const requestStop = (): void => void stopper.stop();
    const updates = createUpdates({
      own,
      env: process.env,
      root,
      bus,
      log,
      now: resolved.now,
      mode: () => workspace.settings.current()["update.mode"],
      running: async () =>
        (await workspace.notebooks.sessions()).flatMap((session) =>
          session
            .state()
            .cells.filter((cell) => cell.status === "running" || cell.status === "queued")
            .map((cell) => ({ notebook: session.ref, cell: cell.id })),
        ),
      ...(resolved.startedBy === undefined ? {} : { startedBy: resolved.startedBy }),
    });
    const requestRestart = (plan: RestartPlan): void => {
      restartPlan = plan;
      openAtRestart = workspace.notebooks.openRefs();
      void stopper.stop();
    };
    const about = () => aboutOf(own, async () => (await workspace.nodes.info()).nodeVersion);
    const duckdbService = { status: () => duckdbStatus(), install: installDuckdb };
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
    const store = createFeedbackStore(jsnb.dir, serverVersion);
    const feedback = createFeedbackNotes(store);
    const tutorial = trackTutorial({
      dir: jsnb.dir,
      listen: bus.listen,
      lessons: async () => (await listExamples()).filter((each) => each.kind === "tutorial"),
      warn: (message, error) => {
        log.warn({ err: error }, message);
      },
    });
    const agentView = createAgentView(redactor);
    const services = {
      ...{ workspace, bus, folders, feedback, tutorial, requestStop, agentView },
      ...{ updates, about, requestRestart },
    };
    const table = createCommandTable({ ...services, sql: duckdbService });
    const dispatch = createDispatch(table, log, agentView.filter);
    const { uiDir, routeTimeoutMs, bundleTimeoutMs } = resolved;
    const endpointOptions = { uiDir, routeTimeoutMs, bundleTimeoutMs, log, feedback: store };
    const pages = pageEndpoints(workspace, jsnb, {
      ...endpointOptions,
      notices: (rest) => noticeFile(own.location, rest),
    });
    const http = await startHttp({
      port: resolved.port,
      token,
      pageKey,
      dispatch,
      pages,
      log,
    }).catch(async (error: unknown) => {
      updates.close();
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
      updates.close();
      await Promise.all([http.close(), workspace.close(), tutorial.close()]);
      const other = await readServerFile(jsnb.serverFile); // the winner's: read, never judged or removed here
      throw new DaemonRunning({ workspace: root, pid: other?.pid ?? 0, port: other?.port ?? 0 });
    }
    await carried.discard();
    const clearWatch = watchRoot({
      root,
      everyMs: resolved.rootCheckMs,
      log,
      stop: () => stopper.stop(),
    });
    // the stop sequence; each step runs even when an earlier one failed, which is logged
    const shutdown = async (): Promise<void> => {
      updates.close();
      const steps: readonly (readonly [string, () => Promise<void>])[] = [
        ["keep the outputs for the update", () => keepOutputs(restartPlan)],
        ["close the notebooks", () => workspace.close()],
        ["write the tutorial's progress", () => tutorial.close()],
        ["close the sockets and the listener", () => http.close()],
        ["remove server.json", () => removeServerFile(jsnb.serverFile, owner)],
        ["start the update", () => restartOn(restartPlan)],
      ];
      for (const [step, run] of steps) {
        await run().catch((error: unknown) => {
          log.error({ err: error }, `the daemon could not ${step} while stopping`);
        });
      }
      log.info({}, "the daemon stopped");
      closeLog();
    };
    /** Before an update's restart: the outputs of the notebooks whose files do not save them, for the next daemon. A
     * slow disk never holds the restart up for long. */
    const keepOutputs = async (plan: RestartPlan | undefined): Promise<void> => {
      if (plan === undefined) return;
      const redact = redactor.view("file");
      const notebooks = (await workspace.notebooks.sessions()).flatMap(({ ref, context }) => {
        if (savesOutputs(context.settings(), context.header)) return [];
        const cells = carriedOf(context.cells.list(), redact);
        return Object.keys(cells).length === 0 ? [] : [{ notebook: ref, cells }];
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"late">((done) => {
        timer = setTimeout(() => {
          done("late");
        }, keepOutputsMs);
      });
      const kept = await Promise.race([writeCarried(jsnb.dir, notebooks, log), late]);
      clearTimeout(timer);
      if (kept === "late")
        log.warn({}, "the outputs were not all kept in time for the update's restart");
    };
    /** Hands the workspace to the update's daemon once this one has let go of everything. */
    const restartOn = async (plan: RestartPlan | undefined): Promise<void> => {
      if (plan === undefined) return;
      log.info({ version: plan.version }, "the daemon restarts on the update");
      handed = await handOver({
        root,
        port,
        token,
        userConfigDir: resolved.userConfigDir,
        logLevel: resolved.logLevel,
        foreground: resolved.logToStderr,
        plan,
        fallback: { daemon: resolved.daemonEntry, ui: resolved.uiDir, cli: resolved.cliEntry },
        pointBack: () => pointBack(installerOf(own.installation), own.version),
        open: openAtRestart,
        env: process.env,
      });
      if (!handed.ok) log.error({ reason: handed.reason }, "no daemon took the workspace over");
      else if (handed.movedTo !== undefined)
        log.error(
          { reason: handed.fellBack, port: handed.movedTo },
          `the update did not start; this version runs again on http://127.0.0.1:${String(handed.movedTo)}/, where open pages must be opened again`,
        );
      else if (handed.fellBack !== undefined)
        log.error({ reason: handed.fellBack }, "the update did not start; this version runs again");
      else log.info({ version: handed.version }, "the update's daemon took the workspace over");
    };
    stopper.arm(() => {
      clearWatch();
      return shutdown();
    });
    const url = `http://127.0.0.1:${String(port)}`;
    log.info({ url, workspace: root }, "the daemon is listening");
    void workspace.git.textconvSync();
    // the notebooks the daemon an update replaced had open: open again, so its pages and agents find them as they were
    for (const ref of resolved.reopen)
      void workspace.notebooks.open(ref).catch((error: unknown) => {
        log.warn(
          { err: error, notebook: ref },
          "a notebook open before the update did not open again",
        );
      });
    return {
      port,
      token,
      url,
      startedAt,
      workspace: root,
      stop: stopper.stop,
      closed: stopper.closed,
      handedOver: () => handed,
    };
  } catch (error) {
    closeLog();
    throw error;
  }
}
