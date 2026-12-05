// Restart to Update, once the daemon has stopped (notebooks saved, kernels and browsers gone, the port free,
// server.json removed): the installed version's daemon is started on the same port with the same token, so the open
// pages reconnect to it by themselves; if it does not listen, the launcher points back at this version and this
// version's daemon starts again in its place, told why (its update state says so), on the same port when it can be had,
// else on any. Either opens again the notebooks that were open here. The token goes to the new process in its environment, which it takes out of its own at once, never on
// a command line.
import { productName } from "@jsnb/core";

import { launchDaemon } from "./files/folders/daemon.js";
import type { Launched } from "./files/folders/daemon.js";
import type { LogLevel } from "./files/logs/logger.js";
import type { RestartPlan } from "./notebook/workspace/updates.js";

/** The variables a restart hands the next daemon. */
export const handOverVariables = {
  token: "NIMBO_DAEMON_TOKEN",
  from: "NIMBO_UPDATED_FROM",
  failed: "NIMBO_UPDATE_FAILED",
  open: "NIMBO_UPDATE_OPEN",
} as const;

export type HandOver = {
  readonly root: string;
  readonly port: number;
  readonly token: string;
  readonly userConfigDir: string;
  readonly logLevel: LogLevel;
  /** The daemon runs in a terminal's foreground: its log goes to stderr, and so does the next one's. */
  readonly foreground: boolean;
  readonly plan: RestartPlan;
  /** This version's own daemon, to start again when the new one does not. */
  readonly fallback: {
    readonly daemon: string | undefined;
    readonly ui: string | undefined;
    readonly cli: string | undefined;
  };
  /** Points the launcher back at this version. */
  readonly pointBack: () => Promise<void>;
  /** The notebooks open here, which the next daemon opens again so the pages and agents find them open. */
  readonly open: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
};

export type HandedOver =
  | { readonly ok: true; readonly version: string; readonly fellBack?: string }
  | { readonly ok: false; readonly reason: string };

const wordsOf = (launched: Launched): string =>
  launched.listening
    ? ""
    : `${launched.name}${launched.message === "" ? "" : `: ${launched.message}`}`;

/** The daemon's arguments after its entry. */
function argsOf(how: HandOver, port: number, ui: string | undefined): string[] {
  return [
    "--workspace",
    how.root,
    "--port",
    String(port),
    "--user-config",
    how.userConfigDir,
    "--log-level",
    how.logLevel,
    ...(ui === undefined ? [] : ["--ui", ui]),
    ...(how.foreground ? ["--foreground"] : []),
  ];
}

/** The environment of the next daemon: this one's, its CLI entry and the variables of the hand-over. */
function envOf(
  how: HandOver,
  cli: string | undefined,
  extra: Readonly<Record<string, string>>,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...how.env };
  for (const name of Object.values(handOverVariables)) Reflect.deleteProperty(env, name);
  if (cli === undefined) Reflect.deleteProperty(env, "NIMBO_CLI_ENTRY");
  else env.NIMBO_CLI_ENTRY = cli;
  return {
    ...env,
    [handOverVariables.token]: how.token,
    [handOverVariables.open]: JSON.stringify(how.open),
    ...extra,
  };
}

/** Starts this version's daemon again after the new one failed; `reason` is the new one's failure. */
async function fallBack(how: HandOver, reason: string): Promise<HandedOver> {
  const { daemon, ui, cli } = how.fallback;
  const version = how.plan.version;
  if (daemon === undefined) return { ok: false, reason };
  await how.pointBack().catch(() => undefined);
  const failed = JSON.stringify({ version, reason });
  const start = (port: number) =>
    launchDaemon(how.root, {
      node: process.execPath,
      args: [daemon, ...argsOf(how, port, ui)],
      env: envOf(how, cli, { [handOverVariables.failed]: failed }),
    });
  let again = await start(how.port);
  // the port went to another program meanwhile: any port, so the workspace keeps a daemon
  if (!again.listening) again = await start(0);
  if (again.listening) return { ok: true, version: how.plan.from, fellBack: reason };
  return {
    ok: false,
    reason: `${productName} ${version} did not start (${reason}), and ${productName} ${how.plan.from} did not start again (${wordsOf(again)}). Run ${productName} open to start it.`,
  };
}

/** Starts the new version's daemon, else this version's again. */
export async function handOver(how: HandOver): Promise<HandedOver> {
  const { paths, version, from } = how.plan;
  const launched = await launchDaemon(how.root, {
    node: paths.node,
    args: [paths.daemon, ...argsOf(how, how.port, paths.ui)],
    env: envOf(how, paths.cli, { [handOverVariables.from]: from }),
  });
  if (launched.listening) return { ok: true, version };
  return fallBack(how, wordsOf(launched));
}
