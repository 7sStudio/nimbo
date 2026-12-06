// The workspace as the daemon serves it: its facts for workspace.info, its settings, secrets and
// packages, the open notebooks and the JSON query engines they share; closed once, at the daemon's stop.
import { defaultRequestTimeoutMs } from "../../kernel/requests.js";
import { join } from "node:path";

import type { IdGenerator, NotebookList } from "@jsnb/core";
import { apiVersion, keybindingsFileName, settingsFileName } from "@jsnb/core";
import type { KernelEntry } from "@jsnb/kernel-node";

import type { EventBus } from "../../events/bus.js";
import { workspaceStream } from "../../events/bus.js";
import type { Log } from "../../events/log.js";
import type { SecretsMeta } from "../../files/secrets/meta.js";
import type { DaemonRedactor } from "../../files/secrets/redactor.js";
import { watchNotebookList } from "./listWatch.js";
import { notebookList } from "../../files/notebooks/list.js";
import type { JsnbDir } from "../../files/workspaceDir.js";
import type { GitService } from "../git/service.js";
import type { TextconvLauncher } from "../git/textconv.js";
import { createGitService } from "../git/service.js";
import type { Language, LanguageOptions } from "../language/language.js";
import { createLanguage } from "../language/language.js";
import { createAdapter } from "../../kernel/debug/adapter.js";
import type { JsonEngines } from "../query/engines.js";
import { createJsonEngines } from "../query/engines.js";
import type { HeadlessService } from "../realm/headlessService.js";
import { createHeadlessService } from "../realm/headlessService.js";
import { serialClear } from "./cacheClear.js";
import type { NotebooksOptions } from "./openings.js";
import type { NodeInfo, NodesOptions, NodesService } from "./nodes.js";
import { createNodes } from "./nodes.js";
import type { Notebooks } from "./notebooks.js";
import { createNotebooks } from "./notebooks.js";
import type { PackagesService } from "./packages.js";
import { createPackages } from "./packages.js";
import type { SecretsService } from "./secrets.js";
import { createSecrets } from "./secrets.js";
import type { KeybindingsService } from "./keybindings.js";
import { openKeybindings } from "./keybindings.js";
import type { SettingsService } from "./settings.js";
import { openSettings } from "./settings.js";

/** What workspace.info reports about the daemon itself. */
type DaemonFacts = {
  readonly root: string;
  readonly serverVersion: string;
  readonly pid: number;
  readonly startedAt: string;
};

type WorkspaceInfo = DaemonFacts &
  NodeInfo & {
    readonly apiVersion: number;
    readonly notebooks: NotebookList;
  };

export type Workspace = {
  readonly facts: DaemonFacts;
  readonly settings: SettingsService;
  /** The user's and the workspace's keybindings.json over the default keys. */
  readonly keybindings: KeybindingsService;
  readonly secrets: SecretsService;
  readonly packages: PackagesService;
  /** The kernels' Node, the machine's Nodes and their install. */
  readonly nodes: NodesService;
  readonly notebooks: Notebooks;
  /** The JSON query engines the notebooks share. */
  readonly engines: JsonEngines;
  /** The daemon's redaction, under the secrets.* settings. */
  readonly redactor: DaemonRedactor;
  /** The TypeScript language service of the notebooks' cells. */
  readonly language: Language;
  /** The Source Control commands over the repository the folder is in. */
  readonly git: GitService;
  readonly info: () => Promise<WorkspaceInfo>;
  /** cache.clear: empties `.jsnb/cache/npm/` while the daemon runs; one clear at a time. */
  readonly clearCache: () => Promise<{ readonly entries: number; readonly bytes: number }>;
  readonly close: () => Promise<void>;
};

export type WorkspaceOptions = {
  readonly facts: DaemonFacts;
  readonly jsnb: JsnbDir;
  /** `$XDG_CONFIG_HOME/nimbo` or `~/.config/nimbo`: where the user settings file lives. */
  readonly userConfigDir: string;
  readonly bus: EventBus;
  readonly log: Log;
  readonly ids: IdGenerator;
  readonly now: () => Date;
  /** The daemon's port, known once it listens (kernels need it for routeUrl). */
  readonly port: () => number;
  readonly kernelEntry: KernelEntry | undefined;
  /** The daemon's redaction (its token and the .env secrets) and what each consumer gets of it; it reads `.env` again
   * after every write, and follows the secrets.* settings from here on. */
  readonly redactor: DaemonRedactor;
  /** The secrets' flags file the redactor reads, which secrets.set, flag, accept and remove write. */
  readonly secretsMeta?: SecretsMeta;
  /** The token and the page key the headless realm's pages authenticate with; absent, no headless realm. */
  readonly pageCredentials?: { readonly token: string; readonly pageKey: string };
  /** How long one packages.add may run; default 10 minutes. */
  readonly installTimeoutMs?: number;
  /** How long a session waits for its kernel's or its page's answer; default 10 s. */
  readonly requestTimeoutMs?: number;
  /** How often the open notebooks' files are checked for a move (moves.ts); the daemon's rootCheckMs. */
  readonly moveCheckMs?: number;
  /** How often the notebook list is read again for files created, deleted or renamed outside nimbo; default 5 s. */
  readonly listCheckMs?: number;
  /** Where the Nodes and the version managers are looked for (the tests give a home of their own). */
  readonly nodes?: Pick<NodesOptions, "env" | "home" | "homebrew" | "checkMs">;
  /** The debug windows' browser runs headless (the tests'). */
  readonly debugWindowsHeadless?: boolean;
  /** The language worker's options (the tests hear each worker started). */
  readonly languageWorker?: LanguageOptions["worker"];
  /** The running nimbo, whose `textconv` git runs as the notebook text driver. */
  readonly launcher: TextconvLauncher;
  /** The runs an update's restart carried for a notebook, given once, when it opens. */
  readonly carried?: NotebooksOptions["carried"];
};

/**
 * The notebooks.changed announcer: each call reads the list as it is then and emits it on the workspace stream,
 * one after another, so the last event carries the latest list; a list that cannot be read is logged, never thrown.
 */
function announcer(root: string, opened: () => readonly string[], bus: EventBus, log: Log) {
  let last: Promise<void> = Promise.resolve();
  return (): Promise<void> => {
    last = last.then(async () => {
      try {
        bus.emit(workspaceStream, "notebooks.changed", {
          notebooks: await notebookList(root, opened()),
        });
      } catch (error) {
        log.warn({ err: error }, "the notebook list could not be read for notebooks.changed");
      }
    });
    return last;
  };
}

/** The headless realm's browser pages, its profiles in `.jsnb/headless/`, or the debug windows', in `.jsnb/window/`,
 * when the daemon gave its page credentials. */
function headlessOf(
  options: WorkspaceOptions,
  settings: SettingsService,
  { window, headed }: { readonly window: boolean; readonly headed: boolean },
): HeadlessService | undefined {
  const credentials = options.pageCredentials;
  if (credentials === undefined) return undefined;
  return createHeadlessService({
    dir: join(options.jsnb.dir, window ? "window" : "headless"),
    headed: window && headed,
    log: options.log,
    credentials: { ...credentials, port: options.port },
    settings: () => {
      const current = settings.current();
      return {
        browser: current["realm.headlessBrowser"],
        sandbox: current["realm.headlessSandbox"],
      };
    },
  });
}

/** Turning realm.headless off closes the open notebooks' headless pages; returns the watch's end. */
function watchHeadlessOff(
  options: WorkspaceOptions,
  settings: SettingsService,
  notebooks: Notebooks,
) {
  const id = "headless-setting";
  options.bus.subscribe({
    id,
    deliver: (event) => {
      if (event.type !== "settings.changed" || settings.current()["realm.headless"]) return;
      void notebooks.sessions().then((open) => {
        for (const session of open) session.realm.headlessOff();
      });
    },
  });
  return (): void => {
    options.bus.unsubscribe(id);
  };
}

/** The secrets.* settings applied to the daemon's redaction now and on every change, and each change of them or of the
 * secrets' flags sent to each live kernel (and `flagsChanged` told); returns the watch's end. */
function followSecrets(
  options: WorkspaceOptions,
  settings: SettingsService,
  notebooks: Notebooks,
  flagsChanged: () => void,
): () => void {
  const { redactor } = options;
  redactor.configure(settings.current());
  const tellKernels = (): void => {
    void notebooks.sessions().then((open) => {
      for (const session of open) session.secretsChanged();
    });
  };
  const id = "secrets-settings";
  options.bus.subscribe({
    id,
    deliver: (event) => {
      if (event.type !== "settings.changed" || !event.data.key.startsWith("secrets.")) return;
      redactor.configure(settings.current());
      tellKernels();
    },
  });
  const stopFlags = redactor.onFlagsChange(() => {
    tellKernels();
    flagsChanged();
  });
  return (): void => {
    options.bus.unsubscribe(id);
    stopFlags();
  };
}

/** git.textconv or git.enabled changed: the text driver installed or removed to match; returns the watch's end. */
function watchTextconv(options: WorkspaceOptions, git: GitService) {
  const id = "textconv-setting";
  options.bus.subscribe({
    id,
    deliver: (event) => {
      if (event.type !== "settings.changed") return;
      if (event.data.key === "git.textconv" || event.data.key === "git.enabled")
        void git.textconvSync();
    },
  });
  return (): void => {
    options.bus.unsubscribe(id);
  };
}

/** Opens the workspace's services (the settings files are read and watched from here on). */
export async function openWorkspace(options: WorkspaceOptions): Promise<Workspace> {
  const { facts, jsnb, bus, log, redactor } = options;
  // the settings and the keybindings, each from the user's file and the workspace's
  const settings = await openSettings(
    { user: join(options.userConfigDir, settingsFileName), workspace: jsnb.settingsFile },
    bus,
    log,
  );
  const keybindingFiles = {
    user: join(options.userConfigDir, keybindingsFileName),
    workspace: join(jsnb.dir, keybindingsFileName),
  };
  const keybindings = await openKeybindings(keybindingFiles, bus, log);
  const engines = createJsonEngines(settings.current);
  let languageEnvChanged = (): void => undefined; // the language service's, once it exists
  const secrets = createSecrets(
    join(facts.root, ".env"),
    { redactor, meta: options.secretsMeta },
    () => {
      languageEnvChanged();
    },
  );
  const headless = headlessOf(options, settings, { window: false, headed: false });
  const headed = options.debugWindowsHeadless !== true;
  const windows = headlessOf(options, settings, { window: true, headed });
  const realm = { secrets: redactor, publicEnv: secrets.publicEnv, headless, windows };
  const debugAdapter = createAdapter({ log });
  const nodes = createNodes({
    root: facts.root,
    bus,
    log,
    settings,
    redact: redactor.view("log"),
    timeoutMs: options.installTimeoutMs ?? 600_000,
    ...(options.nodes ?? {}),
  });
  await nodes.refresh();
  const listChanged = announcer(facts.root, () => notebooks.openRefs(), bus, log); // read once created
  const notebooks = createNotebooks({
    debugAdapter,
    root: facts.root,
    logsDir: jsnb.logs,
    bus,
    log,
    ids: options.ids,
    now: options.now,
    settings: settings.current,
    nodePath: nodes.kernelPath,
    port: options.port,
    kernelEntry: options.kernelEntry,
    engines,
    sqlDirectory: jsnb.sqlCache,
    realm,
    requestTimeoutMs: options.requestTimeoutMs ?? defaultRequestTimeoutMs,
    listChanged,
    recoveryDir: jsnb.recovery,
    ...(options.carried === undefined ? {} : { carried: options.carried }),
    ...(options.moveCheckMs === undefined ? {} : { moveCheckMs: options.moveCheckMs }),
  });
  // the watch on the notebook list for files created, deleted or renamed outside nimbo (listWatch.ts)
  const stopListWatch = watchNotebookList({
    root: facts.root,
    openRefs: () => notebooks.openRefs(),
    announce: listChanged,
    log,
    debounceMs: 300,
    everyMs: options.listCheckMs ?? 5000,
  });
  const stopHeadlessWatch = watchHeadlessOff(options, settings, notebooks);
  const stopSecretsWatch = followSecrets(options, settings, notebooks, () => {
    languageEnvChanged();
  });
  // the language service over the workspace's notebooks, its `.env` names and its settings
  const language = createLanguage({
    root: facts.root,
    bus,
    log,
    session: notebooks.require,
    envNames: async () => ({
      server: await secrets.names(),
      client: Object.keys(await secrets.publicEnv()),
    }),
    setting: (key) => settings.current()[key],
    ...(options.languageWorker ? { worker: options.languageWorker } : {}),
  });
  languageEnvChanged = language.envChanged;
  const packages = createPackages(facts.root, {
    bus,
    log,
    settings: settings.current,
    redact: redactor.view("log"),
    timeoutMs: options.installTimeoutMs ?? 600_000,
  });
  const git = createGitService({
    root: facts.root,
    bus,
    notebooks,
    log,
    launcher: options.launcher,
    textconvWanted: () => {
      const current = settings.current();
      return current["git.textconv"] && current["git.enabled"];
    },
  });
  const stopTextconvWatch = watchTextconv(options, git);
  return {
    facts,
    settings,
    keybindings,
    secrets,
    packages,
    nodes,
    notebooks,
    engines,
    redactor,
    language,
    git,
    // the daemon's facts, the kernels' Node and every notebook of the workspace, open or not
    info: async () => {
      const [list, node] = await Promise.all([
        notebookList(facts.root, notebooks.openRefs()),
        nodes.info(),
      ]);
      return { ...facts, ...node, apiVersion, notebooks: list };
    },
    clearCache: serialClear(jsnb.npmCache, log),
    // js-debug (the kernels' debug sessions end with it), the language worker, the installs, the notebooks, the
    // headless browser, the engines; the watches first
    close: async () => {
      stopTextconvWatch();
      stopSecretsWatch();
      stopHeadlessWatch();
      stopListWatch();
      debugAdapter.stop();
      await git.close();
      await language.close();
      await packages.close();
      await nodes.close();
      await notebooks.closeAll();
      await Promise.all([headless?.stop(), windows?.stop()]);
      await engines.dispose();
      settings.close();
      keybindings.close();
    },
  };
}
