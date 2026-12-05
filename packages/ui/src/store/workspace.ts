// The workspace store: workspace.info, the installed packages with the progress of an add or a remove
// (packages.progress and packages.done, workspace events; remove and cancel since), and the secrets with their flags (never
// values); the info
// is read again when kernel.nodePath changes, since it says which Node the kernels run on. A tutorial lesson's page reads
// the lessons too, and opens the copy of the next one.
import type { EventEnvelope, SecretInfo } from "@jsnb/core";
import type { SocketClient } from "@jsnb/client";
import { defineStore } from "pinia";
import { ref, shallowRef, toRaw } from "vue";

import type { Report } from "./attempt.js";
import { attempter, usePageReport } from "./attempt.js";
import type { ShippedExample } from "./homeExamples.js";
import { errorName } from "./report.js";
import { useSessionStore } from "./socket.js";
import { useUiStore } from "./ui.js";

export type WorkspaceInfo = Awaited<ReturnType<SocketClient["workspace"]["info"]>>;
export type SearchAnswer = Awaited<ReturnType<SocketClient["packages"]["search"]>>;
export type NodeList = Awaited<ReturnType<SocketClient["node"]["list"]>>;
export type NodeVersions = Awaited<ReturnType<SocketClient["node"]["versions"]>>;
export type Installed = { readonly name: string; readonly version: string };
/** The flags a form changes; one left out stays as it is. */
export type SecretFlagChange = {
  readonly live?: boolean;
  readonly public?: boolean;
  readonly show?: boolean;
  readonly note?: string;
};
/** What a run of the package manager does. */
type PackageAction = "add" | "remove";
/** An add or a remove under way, or a Node's install (`node`, its one name `Node <version>`): the names asked for, the
 * manager's lines so far, and which it is. */
export type Install = {
  readonly names: readonly string[];
  readonly lines: readonly string[];
  readonly action: PackageAction | "node";
};

/** The one name a Node's install goes by in the banner. */
const nodeName = (version: string) => `Node ${version.replace(/^v/u, "")}`;

/** A package as a person reads it: a local one's path by its file or folder name. */
export const shownName = (name: string): string =>
  /^(?:\.{1,2}\/|\/|file:)/u.test(name) ? (name.split("/").pop() ?? name) : name;

/** The toast a packages.done leaves, by action and outcome. */
const doneTitles = {
  add: { ok: "Installed", failed: "Could not install" },
  remove: { ok: "Removed", failed: "Could not remove" },
} as const;

/** Whether `names` and `action` are the run `shown`. */
const isShown = (shown: Install, names: readonly string[], action: Install["action"]) =>
  shown.action === action &&
  shown.names.length === names.length &&
  shown.names.every((name, at) => name === names[at]);

/** The last add or remove that failed, kept on screen past its toast until the next run starts; not a cancel or a
 * stop, which the person asked for. */
export type Failure = {
  readonly names: readonly string[];
  readonly action: PackageAction;
  readonly error: string;
};

/** A run someone stopped on purpose: the banner going away says it, no toast. */
const cancels = new Set(["PackagesCancelled", "NodeInstallCancelled"]);

const asked = new Set([...cancels, "DaemonStopping"]);

const failureOf = (done: {
  readonly names: readonly string[];
  readonly ok: boolean;
  readonly error?: string | undefined;
  readonly errorName?: string | undefined;
  readonly action: PackageAction;
}): Failure | null =>
  done.ok || done.error === undefined || asked.has(done.errorName ?? "")
    ? null
    : { names: done.names, action: done.action, error: done.error };

/** The failures of an add or a remove that its packages.done already announced in a toast: the page's report
 * of the call would say them twice. */
const announcedByDone = new Set([
  "PackagesNotAdded",
  "PackagesNotRemoved",
  "PackagesCancelled",
  "PackagesTimedOut",
  "PackageManagerMissing",
  "NodeNotInstalled",
  "NodeInstallCancelled",
  "NodeInstallTimedOut",
  "DaemonStopping",
]);

/** `report`, but for a failure packages.done announced. */
const unlessDone =
  (report: Report): Report =>
  (error) => {
    if (!announcedByDone.has(errorName(error) ?? "")) report(error);
  };

export const useWorkspaceStore = defineStore("workspace", () => {
  const session = useSessionStore();
  const ui = useUiStore();
  const attempt = attempter(usePageReport());
  const runAttempt = attempter(unlessDone(usePageReport()));
  const info = shallowRef<WorkspaceInfo | null>(null);
  const packages = ref<readonly Installed[]>([]);
  /** The run the banner shows. */
  const installing = ref<Install | null>(null);
  /** The page's own runs not yet answered, oldest first, so the banner falls back to one of them when another run's
   * end takes the shown one down (an agent's run ahead of the page's). */
  const own: Install[] = [];
  const failure = ref<Failure | null>(null);
  const secrets = ref<readonly SecretInfo[]>([]);
  /** What of .jsnb/secrets.json could not be read. */
  const secretWarnings = ref<readonly string[]>([]);
  /** The tutorial's lessons, read by a lesson's page (readLessons). */
  const lessons = shallowRef<readonly ShippedExample[]>([]);
  const client = () => session.session().client;

  const readInfo = () => attempt(() => client().workspace.info({}));
  /** workspace.info again (the Explorer's list of notebooks); kept when the read fails. */
  const refreshInfo = async () => {
    info.value = (await readInfo()) ?? info.value;
  };
  const refreshPackages = async () => {
    packages.value = (await attempt(() => client().packages.list({})))?.packages ?? packages.value;
  };
  const refreshSecrets = async () => {
    const listed = await attempt(() => client().secrets.list({}));
    if (listed === undefined) return;
    secrets.value = listed.secrets;
    secretWarnings.value = listed.warnings;
  };

  /** The workspace stream's events this store follows: the installs' progress lines while they run, then a toast and
   * the package list again; kernel.nodePath's change, after which workspace.info says again which Node the kernels run
   * on; and notebooks.changed, the Explorer's list (a file created, deleted or renamed, in nimbo or outside it). */
  const onEvent = (event: EventEnvelope): void => {
    if (event.type === "packages.progress") {
      const { names, line, action } = event.data;
      installing.value = { names, lines: [...(installing.value?.lines ?? []), line], action };
      failure.value = null;
    } else if (event.type === "packages.done") {
      const { names, ok, error, action } = event.data;
      // The run shown ended: the banner goes to the page's own run still waiting, else down; another run's end (a
      // queued one cancelled) leaves the one shown up.
      if (installing.value === null || isShown(installing.value, names, action))
        installing.value = own.find((run) => !isShown(run, names, action)) ?? null;
      failure.value = failureOf(event.data);
      const title = `${doneTitles[action][ok ? "ok" : "failed"]} ${names.map(shownName).join(", ")}`;
      if (!cancels.has(event.data.errorName ?? ""))
        ui.toast({
          kind: ok ? "success" : "error",
          title,
          ...(error === undefined ? {} : { text: error }),
        });
      void refreshPackages();
    } else if (event.type === "node.progress") {
      const names = [nodeName(event.data.version)];
      const lines = installing.value?.action === "node" ? installing.value.lines : [];
      installing.value = { names, lines: [...lines, event.data.line], action: "node" };
    } else if (event.type === "node.done") {
      const { version, ok, error } = event.data;
      const names = [nodeName(version)];
      if (installing.value === null || isShown(installing.value, names, "node"))
        installing.value = own.find((run) => !isShown(run, names, "node")) ?? null;
      if (!cancels.has(event.data.errorName ?? ""))
        ui.toast({
          kind: ok ? "success" : "error",
          title: `${ok ? "Installed" : "Could not install"} ${names[0] ?? ""}`,
          ...(error === undefined ? {} : { text: error }),
        });
    }
    if (
      (event.type === "settings.changed" && event.data.key === "kernel.nodePath") ||
      event.type === "node.changed"
    )
      void refreshInfo();
    if (event.type === "notebooks.changed" && info.value !== null)
      info.value = { ...info.value, notebooks: event.data.notebooks };
  };

  /** packages.add or packages.remove; the progress arrives as events. A run that failed before the manager ran (a name
   * the daemon refuses, a lost socket) sends no packages.done: the run it began is over all the same. */
  async function runPackages<T>(
    action: Install["action"],
    names: readonly string[],
    run: (names: string[]) => Promise<T | undefined>,
  ) {
    const mine: Install = { names, lines: [], action };
    installing.value = mine;
    failure.value = null;
    own.push(mine);
    const done = await run([...names]).finally(() => {
      own.splice(own.indexOf(mine), 1);
    });
    // answered, the run is over: a local path the daemon renamed (relative to the workspace) never matched its events
    if (toRaw(installing.value) === mine) installing.value = null;
    return done;
  }

  /** A notice an answer carries (a path out of the workspace now in package.json), as a toast. */
  const noticeOf = <T extends { readonly notice?: string | undefined }>(answer: T | undefined) => {
    if (answer?.notice !== undefined)
      ui.toast({ kind: "info", title: "Installed", text: answer.notice });
    return answer;
  };

  return {
    info,
    packages,
    installing,
    failure,
    secrets,
    secretWarnings,
    onEvent,
    refreshPackages,
    refreshSecrets,
    refreshInfo,
    lessons,
    /** The tutorial's lessons from examples.list; none when it cannot be read (the page then shows no lesson aids). */
    readLessons: async () => {
      const answer = await client()
        .examples.list({})
        .catch(() => undefined);
      lessons.value = answer?.examples.filter((each) => each.kind === "tutorial") ?? [];
    },
    /** The workspace's copy of the lesson `name` (tutorial/<lesson>.jsnb), copied first when it is not there; undefined
     * when the copy failed (a toast). */
    lessonCopy: async (name: string): Promise<string | undefined> => {
      const copy = `${name}.jsnb`;
      if (info.value?.notebooks.some((each) => each.path === copy) === true) return copy;
      return (await attempt(() => client().examples.copy({ name })))?.path;
    },
    /** Loads everything and follows the install events; loads the packages and the secrets again after a gap in the
     * workspace stream (an install that ended while the socket was away). */
    start: async () => {
      session.session().onWorkspaceEvent(onEvent);
      session.session().onWorkspaceGap(() => {
        // the packages.done that ended an install may be among the events missed: an install still running says so
        // again with its next progress line
        installing.value = null;
        void Promise.all([refreshPackages(), refreshSecrets()]);
      });
      const loaded = readInfo();
      await Promise.all([refreshPackages(), refreshSecrets()]);
      info.value = (await loaded) ?? null;
    },
    addPackages: async (names: readonly string[]) =>
      noticeOf(
        await runPackages("add", names, (asked) =>
          runAttempt(() => client().packages.add({ names: asked })),
        ),
      ),
    /** packages.search: the answer, or the failure's message to show in place of results (no toast); undefined when
     * `signal` aborted it (a later search took its place). */
    search: async (
      query: string,
      limit: number,
      signal: AbortSignal,
    ): Promise<SearchAnswer | string | undefined> => {
      try {
        return await client().packages.search({ query, limit }, { signal });
      } catch (error) {
        if (signal.aborted) return undefined;
        return error instanceof Error ? error.message : String(error);
      }
    },
    /** packages.remove, its progress and its end as an add's. */
    removePackages: (names: readonly string[]) =>
      runPackages("remove", names, (asked) =>
        runAttempt(() => client().packages.remove({ names: asked })),
      ),
    /** packages.cancel of the run the banner shows, queued or under way, whoever started it (the page, or an agent
     * the person at the page may stop): it fails PackagesCancelled, whose packages.done ends it here. */
    cancelPackages: () => {
      if (installing.value?.action === "node") return runAttempt(() => client().node.cancel({}));
      const names = installing.value?.names;
      return runAttempt(() =>
        client().packages.cancel(names === undefined ? {} : { names: [...names] }),
      );
    },
    /** node.list: the machine's Nodes, the kernels' one and what .nvmrc asks; undefined when it failed (reported). */
    listNodes: () => attempt(() => client().node.list({})),
    /** node.use; workspace.info is read again from node.changed. */
    useNode: (choice: { readonly path?: string; readonly reset?: true }) =>
      attempt(() => client().node.use(choice)),
    /** node.pin: .nvmrc holds the kernels' version. */
    pinNode: async () => {
      const done = await attempt(() => client().node.pin({}));
      if (done !== undefined)
        ui.toast({ kind: "success", title: `Wrote .nvmrc: ${done.text.trim()}` });
      return done;
    },
    /** node.versions: the answer, or the failure's message to show in place of the list; undefined once `signal`
     * aborted it. */
    nodeVersions: async (signal: AbortSignal): Promise<NodeVersions | string | undefined> => {
      try {
        return await client().node.versions({}, { signal });
      } catch (error) {
        if (signal.aborted) return undefined;
        return error instanceof Error ? error.message : String(error);
      }
    },
    /** node.install, its progress in the installing banner as a package install's. */
    installNode: (version: string) =>
      runPackages("node", [nodeName(version)], () =>
        runAttempt(() => client().node.install({ version })),
      ),
    /** secrets.set with the flags changed, then the list again; the value is never kept here. */
    setSecret: async (name: string, value: string, flags: SecretFlagChange = {}) => {
      const done = await attempt(() => client().secrets.set({ name, value, ...flags }));
      await refreshSecrets();
      return done;
    },
    /** secrets.flag: the flags alone, the value as it is. */
    flagSecret: async (name: string, flags: SecretFlagChange) => {
      const done = await attempt(() => client().secrets.flag({ name, ...flags }));
      await refreshSecrets();
      return done;
    },
    /** secrets.accept: the pending flags of `name` applied. */
    acceptSecret: async (name: string) => {
      const done = await attempt(() => client().secrets.accept({ name }));
      await refreshSecrets();
      return done;
    },
    /** secrets.remove: its .env lines and its flags. */
    removeSecret: async (name: string) => {
      const done = await attempt(() => client().secrets.remove({ name }));
      await refreshSecrets();
      return done;
    },
  };
});
