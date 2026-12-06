// Restart to Update, once the daemon has stopped (notebooks saved, kernels and browsers gone, the port free,
// server.json removed): the installed version's daemon is started on the same port with the same token, so the open
// pages reconnect to it by themselves; if it does not listen, the launcher points back at this version and this
// version's daemon starts again in its place, told why (its update state says so), on the same port: a port another
// program took meanwhile is waited for a few seconds, and only then is any port taken, which the open pages cannot find,
// so the reason, the log and the terminal say the new address. Either opens again the notebooks that were open here,
// with the outputs this daemon left for it in `.jsnb/` (files/update/carriedOutputs.ts).
// The token goes to the new process in its environment, which it takes out of its own at once, never on a command
// line.
import { createServer } from "node:net";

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
  | {
      readonly ok: true;
      readonly version: string;
      readonly fellBack?: string;
      /** The port the workspace's daemon listens on now, when it is not the old one. */
      readonly movedTo?: number;
    }
  | { readonly ok: false; readonly reason: string };

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Whether `port` on 127.0.0.1 can be listened on now. */
const portFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => {
      resolve(false);
    });
    probe.listen(port, "127.0.0.1", () => {
      probe.close(() => {
        resolve(true);
      });
    });
  });

/** Waits up to `ms` for `port` to be free again; whether it is. */
async function portFreeWithin(port: number, ms: number): Promise<boolean> {
  for (let waited = 0; ; waited += 250) {
    if (await portFree(port)) return true;
    if (waited >= ms) return false;
    await sleep(250);
  }
}

/** How long a fallback waits for its old port before it takes another. */
const portWaitMs = 5_000;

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
  const start = (port: number, words: string) =>
    launchDaemon(how.root, {
      node: process.execPath,
      args: [daemon, ...argsOf(how, port, ui)],
      env: envOf(how, cli, {
        [handOverVariables.failed]: JSON.stringify({ version, reason: words }),
      }),
    });
  let again = (await portFreeWithin(how.port, portWaitMs))
    ? await start(how.port, reason)
    : undefined;
  if (again?.listening === true) return { ok: true, version: how.plan.from, fellBack: reason };
  // another program holds the port: any port, so the workspace keeps a daemon, said wherever the person looks
  const elsewhere = await freePort();
  const moved = `${reason}; port ${String(how.port)} was taken, so it runs on port ${String(elsewhere)}: open pages cannot reach it, open http://127.0.0.1:${String(elsewhere)}/ again`;
  again = await start(elsewhere, moved);
  if (again.listening)
    return { ok: true, version: how.plan.from, fellBack: moved, movedTo: elsewhere };
  return {
    ok: false,
    reason: `${productName} ${version} did not start (${reason}), and ${productName} ${how.plan.from} did not start again (${wordsOf(again)}). Run ${productName} open to start it.`,
  };
}

/** A port free now, chosen by the system. */
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => {
        resolve(port);
      });
    });
  });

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
