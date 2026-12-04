// The Nodes of the workspace: which binary the kernels start on and why, the machine's Nodes for node.list, choosing
// one (node.use), pinning it in .nvmrc (node.pin), the versions on offer (node.versions) and their install through the
// machine's version manager (node.install, node.cancel).
//
// Decision: the kernels' Node is the kernel.nodePath setting when it is set (an explicit choice wins), else the newest
// installed Node the workspace's .nvmrc or .node-version matches when the kernels can run on it, else the daemon's own.
// A wanted version that is not installed, or too old, leaves the kernels on that fallback and is reported, never
// blocking. The files are read again every few seconds and the setting is heard as it changes: a change emits
// node.changed and the next kernel to start takes it, while a running kernel keeps its Node until it restarts, as with
// any change of kernel.nodePath. Choosing the Node that the files or the daemon would give anyway removes the setting
// rather than pinning a path, so .nvmrc keeps deciding.
import { lstat, realpath, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import type { NodeFrom, NodeInstall, NodeManager, NodeWanted } from "@jsnb/core";
import { InvalidParams, JsnbError } from "@jsnb/core";
import { minimumNodeMajor, nodeVersionOf } from "@jsnb/kernel-node";

import type { EventBus } from "../../events/bus.js";
import { workspaceStream } from "../../events/bus.js";
import type { Log } from "../../events/log.js";
import type { FoundNode } from "../../files/node/discover.js";
import { discoverNodes } from "../../files/node/discover.js";
import type { Release } from "../../files/node/dist.js";
import { distMirror, indexLines, offered, readReleases } from "../../files/node/dist.js";
import type { Installer } from "../../files/node/managers.js";
import { findInstaller, installRun } from "../../files/node/managers.js";
import type { Wanted } from "../../files/node/wanted.js";
import { nvmLtsLines, readWorkspaceNode } from "../../files/node/wanted.js";
import { bestMatch, ltsLines, parseSpec, parseVersion } from "../../files/node/versionSpec.js";
import { ManagerOutput, remedyFor } from "../../files/packages/managerOutput.js";
import { managerFor } from "../../files/packages/manager.js";
import { npmConfig } from "../../files/packages/npmrc.js";
import { registryAccess } from "../../files/packages/registry.js";
import { runManager } from "./managerProcess.js";
import {
  NodeInstallBusy,
  NodeInstallCancelled,
  NodeInstallTimedOut,
  NodeManagerMissing,
  NodeNotFound,
  NodeNotInstalled,
  NodePinRefused,
  NodeUnusable,
} from "./nodeErrors.js";
import { binaryNodeVersion } from "./nodeVersion.js";
import { DaemonStopping } from "./openErrors.js";
import type { SettingsService } from "./settings.js";

type Env = Readonly<Record<string, string | undefined>>;

type Current = { readonly version: string; readonly path: string; readonly from: NodeFrom };

type NodeList = {
  readonly nodes: readonly NodeInstall[];
  readonly current: Current;
  readonly wanted: NodeWanted | null;
  readonly engines: string | null;
  readonly minimum: number;
  readonly installer: NodeManager | null;
  readonly missing?: string;
};

export type NodeInfo = {
  readonly nodeVersion: string;
  readonly nodeFrom: NodeFrom;
  readonly nodeWanted: NodeWanted | null;
};

export type NodesService = {
  /** The binary the next kernel starts on; null for the daemon's Node. */
  readonly kernelPath: () => string | null;
  /** Reads the setting and the files again and emits node.changed when the kernels' Node or the wanted one changed. */
  readonly refresh: () => Promise<void>;
  readonly info: () => Promise<NodeInfo>;
  readonly list: () => Promise<NodeList>;
  readonly use: (choice: {
    readonly path?: string | undefined;
    readonly version?: string | undefined;
    readonly reset?: boolean | undefined;
  }) => Promise<{ readonly current: Current }>;
  readonly pin: (version?: string) => Promise<{ readonly path: string; readonly text: string }>;
  readonly versions: (signal?: AbortSignal) => Promise<{
    readonly mirror: string;
    readonly versions: readonly {
      readonly version: string;
      readonly lts: string | null;
      readonly date: string | null;
      readonly usable: boolean;
    }[];
  }>;
  readonly install: (version: string) => Promise<{
    readonly manager: NodeManager;
    readonly version: string;
    readonly path: string | null;
  }>;
  readonly cancel: () => { readonly cancelled: string | null };
  readonly close: () => Promise<void>;
};

export type NodesOptions = {
  readonly root: string;
  readonly bus: EventBus;
  readonly log: Log;
  readonly settings: SettingsService;
  readonly redact: (text: string) => string;
  /** How long one install may run before its manager is killed. */
  readonly timeoutMs: number;
  /** The environment and home the managers and Nodes are looked up from; the daemon's by default. */
  readonly env?: Env;
  readonly home?: string;
  /** Homebrew's prefixes (the tests give none). */
  readonly homebrew?: readonly (string | undefined)[];
  /** How often the files are read again; 2 s by default, 0 for never. */
  readonly checkMs?: number;
};

/** How long a discovery of the machine's Nodes is reused. */
const discoveryMs = 5000;

const daemonNode = (): string => process.execPath;

const usableMajor = (major: number) => major >= minimumNodeMajor;
const tooOld = `needs Node ${String(minimumNodeMajor)}+`;

/** The resolution: the kernels' Node and the workspace's wish. */
type Resolved = {
  readonly from: NodeFrom;
  /** The binary kernels start on; null for the daemon's. */
  readonly path: string | null;
  /** The version when the resolution knows it (a match of the files). */
  readonly version?: string;
  readonly wanted: NodeWanted | null;
  readonly engines: string | null;
};

/** At most four progress-bar lines a second: a download's percentages are many. */
function throttled(emit: (line: string) => void): (line: string) => void {
  let last = 0;
  return (line) => {
    const bar = /^[#\s=>-]*\d{1,3}(?:\.\d)?%\s*$/u.test(line);
    const now = Date.now();
    if (bar && now - last < 250) return;
    if (bar) last = now;
    emit(line);
  };
}

/** nvm's lines that say why an install failed, and what to do about each. */
const nvmRemedies: readonly (readonly [RegExp, string])[] = [
  [/Version '.*' not found|not found - try|No such version/iu, "No such Node version: check it."],
  [
    /Could not resolve host|curl: \(6\)|curl: \(7\)|curl: \(28\)|Connection refused|timed out/iu,
    "The Node mirror could not be reached: check the network, a proxy (HTTPS_PROXY) or NVM_NODEJS_ORG_MIRROR.",
  ],
  [
    /SSL certificate|curl: \(60\)|certificate verify failed|self[- ]signed/iu,
    "The mirror's certificate is not trusted: trust its CA (SSL_CERT_FILE, NODE_EXTRA_CA_CERTS).",
  ],
  [
    /curl: \(56\)|Proxy CONNECT aborted|407/iu,
    "The proxy refused the download: check HTTPS_PROXY.",
  ],
  [/checksums? (?:do not match|mismatch)/iu, "The download was corrupt: try again."],
];

/** The line of a manager's output that says why it failed: the last that reads as an error. */
function reasonOf(lines: readonly string[]): string | undefined {
  const failing = /not found|fail|error|could not|cannot|curl: \(\d+\)|denied|mismatch/iu;
  const line = [...lines]
    .reverse()
    .find((each) => failing.test(each))
    ?.trim();
  if (line === undefined || line === "") return undefined;
  const flat = line.replace(/\s+/gu, " ");
  return flat.length > 300 ? `${flat.slice(0, 299)}…` : flat;
}

const remedyOf = (text: string): string | undefined =>
  nvmRemedies.find(([pattern]) => pattern.test(text))?.[1] ?? remedyFor(text);

/** The installer's name, `manager` of every error and event. */
const managerOf = (installer: Installer): NodeManager => installer.manager;

const codeOf = (error: unknown): unknown =>
  error instanceof Error ? Reflect.get(error, "code") : undefined;

/** The workspace's Nodes. */
export function createNodes(options: NodesOptions): NodesService {
  const { root, bus, log, settings } = options;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const stop = new AbortController();
  const versionOfBinary = binaryNodeVersion();
  const brew = options.homebrew === undefined ? {} : { homebrew: options.homebrew };
  let files: Pick<Resolved, "wanted" | "engines"> = { wanted: null, engines: null };
  let stamp = "";
  let announced = "";
  let discovered:
    { readonly at: number; readonly nodes: Promise<readonly FoundNode[]> } | undefined;
  let indexed: ReadonlyMap<number, string> = new Map();
  let running: { readonly version: string; readonly cancel: AbortController } | undefined;
  let installing: Promise<unknown> = Promise.resolve();

  const nodes = (): Promise<readonly FoundNode[]> => {
    if (discovered === undefined || Date.now() - discovered.at > discoveryMs)
      discovered = {
        at: Date.now(),
        nodes: discoverNodes({
          env,
          home,
          ...(options.homebrew === undefined ? {} : { homebrew: options.homebrew }),
        }),
      };
    return discovered.nodes;
  };

  const lines = async () =>
    ltsLines(new Map([...(await nvmLtsLines(env.NVM_DIR ?? join(home, ".nvm"))), ...indexed]));

  /** The newest installed Node `wanted` matches, with whether the kernels can run on it. */
  const matchOf = async (wanted: Wanted): Promise<NodeWanted> => {
    const match =
      wanted.parsed === undefined
        ? undefined
        : bestMatch(wanted.parsed, await nodes(), await lines());
    return {
      file: wanted.file,
      spec: wanted.spec,
      version: match?.text ?? null,
      path: match?.path ?? null,
      usable: match !== undefined && usableMajor(match.major),
    };
  };

  /** The resolution now: the setting as it is this moment over what the files asked when last read. */
  const resolved = (): Resolved => {
    const setting = settings.current()["kernel.nodePath"];
    const { wanted, engines } = files;
    if (setting !== null) return { from: "setting", path: setting, wanted, engines };
    if (wanted?.usable === true && wanted.path !== null && wanted.version !== null)
      return { from: wanted.file, path: wanted.path, version: wanted.version, wanted, engines };
    return { from: "daemon", path: null, wanted, engines };
  };

  /** node.changed when the resolution differs from the one last announced. */
  const announce = (): void => {
    const now = resolved();
    const text = JSON.stringify(now);
    if (text === announced) return;
    const first = announced === "";
    announced = text;
    log.info({ from: now.from, path: now.path }, "the kernels' Node");
    if (!first)
      bus.emit(workspaceStream, "node.changed", { from: now.from, path: now.path ?? daemonNode() });
  };

  let refreshedAt = 0;
  const refresh = async (): Promise<void> => {
    refreshedAt = Date.now();
    const read = await readWorkspaceNode(root);
    stamp = read.stamp;
    files = {
      wanted: read.wanted === null ? null : await matchOf(read.wanted),
      engines: read.engines,
    };
    announce();
  };

  // the setting heard as it changes; the files read again every few seconds
  const stopListening = bus.listen((event) => {
    if (event.type === "settings.changed" && event.data.key === "kernel.nodePath") announce();
  });
  const checkMs = options.checkMs ?? 2000;
  const timer =
    checkMs > 0
      ? setInterval(() => {
          // a wanted version not installed is looked for again now and then: a terminal's nvm may install it
          const looking = files.wanted?.version === null && Date.now() - refreshedAt > 10 * checkMs;
          void readWorkspaceNode(root)
            .then((read) => (read.stamp === stamp && !looking ? undefined : refresh()))
            .catch((error: unknown) => {
              log.warn({ err: error }, "the workspace's .nvmrc could not be read");
            });
        }, checkMs)
      : undefined;
  timer?.unref();

  const current = async (): Promise<Current> => {
    const now = resolved();
    return {
      version: now.version ?? (await versionOfBinary(now.path)),
      path: now.path ?? daemonNode(),
      from: now.from,
    };
  };

  /** The Node a choice names: a binary that answers a version the kernels run on, or the newest usable match. */
  async function chosen(choice: {
    readonly path?: string | undefined;
    readonly version?: string | undefined;
  }): Promise<string> {
    if (choice.version !== undefined) {
      const spec = parseSpec(choice.version);
      if (spec === undefined)
        throw new InvalidParams({
          issues: [
            {
              path: ["version"],
              message: "not a version .nvmrc can hold (22, 22.3.0, lts/*, node)",
            },
          ],
        });
      const usable = (await nodes()).filter((each) => usableMajor(each.major));
      const match = bestMatch(spec, usable, await lines());
      if (match === undefined) throw new NodeNotFound({ version: choice.version });
      return match.path;
    }
    const path = isAbsolute(choice.path ?? "")
      ? (choice.path ?? "")
      : resolve(root, choice.path ?? "");
    const version = await nodeVersionOf(path);
    const parsed = parseVersion(version);
    if (parsed === undefined) throw new NodeNotFound({ path });
    if (!usableMajor(parsed.major))
      throw new NodeUnusable({ path, version, minimum: minimumNodeMajor });
    return path;
  }

  /** The path the kernels would take with no setting: the files' usable match, else the daemon's. */
  const fallback = (): string =>
    files.wanted?.usable === true && files.wanted.path !== null ? files.wanted.path : daemonNode();

  async function sameFile(a: string, b: string): Promise<boolean> {
    const [x, y] = await Promise.all([a, b].map((path) => realpath(path).catch(() => path)));
    return x === y;
  }

  async function install(version: string) {
    if (running !== undefined) throw new NodeInstallBusy({ version: running.version });
    const cancel = new AbortController();
    running = { version, cancel };
    const found = await findInstaller({ env, home, ...brew }).catch((error: unknown) => {
      running = undefined;
      throw error;
    });
    if (found.kind === "missing") {
      running = undefined;
      throw new NodeManagerMissing(found.reason);
    }
    const { installer } = found;
    const manager = managerOf(installer);
    const output = new ManagerOutput();
    const seen: string[] = [];
    const emit = throttled((line) => {
      bus.emit(workspaceStream, "node.progress", { version, manager, line });
    });
    const ended: (failure: unknown) => never = (failure) => {
      const message = failure instanceof Error ? failure.message : String(failure);
      log[failure instanceof NodeInstallCancelled ? "info" : "error"](
        { version, manager },
        `installing Node failed: ${message}`,
      );
      bus.emit(workspaceStream, "node.done", {
        version,
        manager,
        ok: false,
        error: message,
        ...(failure instanceof JsnbError ? { errorName: failure.name } : {}),
      });
      throw failure;
    };
    const timeout = AbortSignal.timeout(options.timeoutMs);
    try {
      const config = await npmConfig({ root, env, home });
      const mirror = distMirror(config);
      const run = installRun(installer, version, {
        env,
        ...(mirror.custom ? { mirror: mirror.base } : {}),
      });
      log.info({ version, manager }, "installing Node");
      let code: number | null;
      try {
        code = await runManager({
          command: run.command,
          args: run.args,
          cwd: home,
          env: run.env,
          signal: AbortSignal.any([stop.signal, timeout, cancel.signal]),
          onLine: (raw) => {
            const line = options.redact(raw);
            output.push(line);
            seen.push(line);
            if (seen.length > 40) seen.shift();
            emit(line);
          },
        });
      } catch (error) {
        if (codeOf(error) === "ENOENT") ended(new NodeManagerMissing(`${manager} not found`));
        if (timeout.aborted)
          ended(
            new NodeInstallTimedOut(
              { version, manager, timeoutMs: options.timeoutMs },
              { cause: error },
            ),
          );
        if (stop.signal.aborted) ended(new DaemonStopping({ names: [`node@${version}`] }));
        if (cancel.signal.aborted)
          ended(new NodeInstallCancelled({ version, manager }, { cause: error }));
        ended(error);
      }
      if (code !== 0) {
        const reason = reasonOf(seen);
        const remedy = remedyOf(seen.join("\n"));
        ended(
          new NodeNotInstalled({
            version,
            manager,
            exitCode: code,
            output: output.tail(5),
            ...(reason === undefined ? {} : { reason }),
            ...(remedy === undefined ? {} : { remedy }),
          }),
        );
      }
      discovered = undefined;
      const spec = parseSpec(version);
      const sourced = (await nodes()).filter((each) => each.sources.includes(manager));
      const match = spec === undefined ? undefined : bestMatch(spec, sourced);
      log.info({ version, manager, path: match?.path }, "Node installed");
      bus.emit(workspaceStream, "node.done", { version, manager, ok: true });
      await refresh();
      return {
        manager,
        version: match?.text ?? version.replace(/^v/u, ""),
        path: match?.path ?? null,
      };
    } finally {
      running = undefined;
    }
  }

  return {
    kernelPath: () => resolved().path,
    refresh,
    info: async () => {
      const { version, from } = await current();
      return { nodeVersion: version, nodeFrom: from, nodeWanted: files.wanted };
    },
    list: async () => {
      await refresh();
      const [found, installer] = await Promise.all([
        nodes(),
        findInstaller({ env, home, ...brew }),
      ]);
      return {
        nodes: found.map((each) => ({
          version: each.text,
          path: each.path,
          sources: each.sources,
          usable: usableMajor(each.major),
          ...(usableMajor(each.major) ? {} : { reason: tooOld }),
        })),
        current: await current(),
        wanted: files.wanted,
        engines: files.engines,
        minimum: minimumNodeMajor,
        installer: installer.kind === "found" ? installer.installer.manager : null,
        ...(installer.kind === "missing" ? { missing: installer.reason } : {}),
      };
    },
    use: async (choice) => {
      const given = [choice.path, choice.version, choice.reset === true ? true : undefined].filter(
        (each) => each !== undefined,
      );
      if (given.length !== 1)
        throw new InvalidParams({
          issues: [{ path: [], message: "give one of path, version or reset" }],
        });
      await refresh();
      const path = choice.reset === true ? undefined : await chosen(choice);
      const pinned = path !== undefined && !(await sameFile(path, fallback()));
      if (pinned) await settings.set("kernel.nodePath", path, "workspace");
      else if (settings.current()["kernel.nodePath"] !== null)
        await settings.set("kernel.nodePath", undefined, "workspace");
      await refresh();
      return { current: await current() };
    },
    pin: async (version) => {
      const text = `${(version ?? (await current()).version).replace(/^v/u, "")}\n`;
      if (parseSpec(text.trim()) === undefined)
        throw new NodeNotFound({ path: (await current()).path });
      const path = join(root, ".nvmrc");
      const stats = await lstat(path).catch(() => undefined);
      if (stats !== undefined && !stats.isFile())
        throw new NodePinRefused({ path: ".nvmrc", reason: "it is not a regular file" });
      const temporary = join(root, `.nvmrc.${String(process.pid)}.tmp`);
      await writeFile(temporary, text, { flag: "wx" });
      await rename(temporary, path);
      await refresh();
      return { path: ".nvmrc", text };
    },
    versions: async (signal) => {
      const config = await npmConfig({ root, env, home });
      const manager = managerFor(root, settings.current()["packages.manager"]);
      const access = await registryAccess({ root, env, home, manager });
      const mirror = distMirror(config).base;
      const releases: readonly Release[] = await readReleases({
        access,
        mirror,
        ...(signal === undefined ? {} : { signal }),
      });
      indexed = indexLines(releases);
      return {
        mirror,
        versions: offered(releases).map((release) => ({
          version: release.text,
          lts: release.lts,
          date: release.date,
          usable: usableMajor(release.major),
        })),
      };
    },
    install: (version) => {
      const turn = install(version.trim());
      installing = turn.catch(() => undefined);
      return turn;
    },
    cancel: () => {
      if (running === undefined) return { cancelled: null };
      running.cancel.abort();
      return { cancelled: running.version };
    },
    close: async () => {
      stop.abort();
      if (timer !== undefined) clearInterval(timer);
      stopListening();
      await installing;
    },
  };
}
