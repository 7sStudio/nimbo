// The Source Control view's commands, on both pages: stage, unstage and discard whole files or one change (a hunk, a cell),
// commit the message box, open a changed file. Discard asks first, as VS Code does, and a commit with nothing staged
// asks whether to stage everything (VS Code's smart commit); each is sent again, answered, from its dialog.
import { notebookPageUrl } from "../store/address.js";
import { placeOf } from "../store/layout.js";
import type { GitChangePick } from "../store/git.js";
import { useGitStore } from "../store/git.js";
import { useHistoryStore } from "../store/history.js";
import { useUiStore } from "../store/ui.js";
import type { Args, Command } from "./command.js";
import { stringArg, uiCommand as ui } from "./command.js";
import { ask, gitWrite } from "./gitCall.js";
import { consented } from "./consent.js";

/** The `paths` argument: a list of strings, or `path` alone. */
function pathsArg(args: Args | undefined): readonly string[] {
  const list = args?.paths;
  if (Array.isArray(list)) return list.filter((each): each is string => typeof each === "string");
  const one = stringArg(args, "path");
  return one === undefined ? [] : [one];
}

const hasPaths = (args?: Args) => pathsArg(args).length > 0;

const spanOf = (value: unknown): { from: number; to: number } | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const from: unknown = Reflect.get(value, "from");
  const to: unknown = Reflect.get(value, "to");
  return typeof from === "number" && typeof to === "number" ? { from, to } : undefined;
};

/** One change from the arguments: `path` with a chunk's `lines` or a notebook's `cell`, and the diff's `digest`. */
function changeArg(args: Args | undefined): GitChangePick | undefined {
  const path = stringArg(args, "path");
  if (path === undefined) return undefined;
  const digest = stringArg(args, "digest");
  const cell = stringArg(args, "cell");
  const lines: unknown = args?.lines;
  const before =
    typeof lines === "object" && lines !== null ? spanOf(Reflect.get(lines, "before")) : undefined;
  const after =
    typeof lines === "object" && lines !== null ? spanOf(Reflect.get(lines, "after")) : undefined;
  const picked =
    cell !== undefined
      ? { cell }
      : before !== undefined || after !== undefined
        ? { lines: { ...(before ? { before } : {}), ...(after ? { after } : {}) } }
        : undefined;
  return picked === undefined
    ? undefined
    : { path, ...picked, ...(digest === undefined ? {} : { digest }) };
}

const hasChange = (args?: Args) => changeArg(args) !== undefined;

/** Stage, Unstage and Discard of one hunk or cell; Discard asks first, as for a file. */
function changeCommands(
  git: ReturnType<typeof useGitStore>,
  store: ReturnType<typeof useUiStore>,
): readonly Command[] {
  const run = (work: (change: GitChangePick) => Promise<unknown>) => (args?: Args) => {
    const change = changeArg(args);
    return change === undefined ? undefined : work(change);
  };
  return [
    gitWrite("ui.git.stageChange", "Stage Change", run(git.stageChange), hasChange),
    gitWrite("ui.git.unstageChange", "Unstage Change", run(git.unstageChange), hasChange),
    gitWrite(
      "ui.git.discardChange",
      "Discard Change",
      (args) => {
        const change = changeArg(args);
        if (change === undefined) return undefined;
        if (confirmed(args)) return git.discardChange(change);
        ask(store, {
          title: change.cell === undefined ? "Discard this change?" : "Discard this cell's change?",
          description: "This cannot be undone.",
          button: "Discard",
          danger: true,
          command: "ui.git.discardChange",
          args: { ...change },
        });
        return undefined;
      },
      hasChange,
    ),
  ];
}

/** The notebook page of `path`, at `cell` when given: this tab's own notebook shows again with the cell selected;
 * another notebook opens in this tab. */
function openFile(
  path: string,
  cell: string | undefined,
  store: ReturnType<typeof useUiStore>,
): void {
  const here = decodeURIComponent(location.pathname.replace(/^\/ui\//u, ""));
  if (here !== path) {
    location.assign(
      `${notebookPageUrl(path, location)}${cell === undefined ? "" : `#cell=${encodeURIComponent(cell)}`}`,
    );
    return;
  }
  store.page = null;
  if (cell !== undefined) store.select(cell);
}

/** The Source Control view, where the history shows. */
function showView(store: ReturnType<typeof useUiStore>): void {
  const place = placeOf("sourceControl");
  if (place !== undefined) store.openPlace(place);
}

const confirmed = (args?: Args) => consented(args);

/** Commit: with nothing staged it asks first whether to stage everything, VS Code's smart commit. */
function commitCommand(
  git: ReturnType<typeof useGitStore>,
  store: ReturnType<typeof useUiStore>,
): Command {
  return gitWrite(
    "ui.git.commit",
    "Commit",
    (args) => {
      const repo = git.repo;
      if (repo === null || git.message.trim() === "") return undefined;
      const nothingStaged = repo.staged.length === 0;
      if (nothingStaged && args?.all !== true && !confirmed(args)) {
        store.overlay = { kind: "confirmGit", action: "commitAll", paths: [] };
        return undefined;
      }
      return git.commit(nothingStaged || args?.all === true);
    },
    () => git.repo !== null && git.message.trim() !== "",
  );
}

/** View History and Open File History: the History section of the Source Control view. */
function historyCommands(
  git: ReturnType<typeof useGitStore>,
  store: ReturnType<typeof useUiStore>,
): readonly Command[] {
  return [
    ui(
      "ui.git.history",
      "View History",
      () => {
        showView(store);
        return useHistoryStore().show(null);
      },
      () => git.repo !== null,
    ),
    ui(
      "ui.git.fileHistory",
      "Open File History",
      (args) => {
        const path = stringArg(args, "path");
        if (path === undefined) return undefined;
        showView(store);
        return useHistoryStore().show(path);
      },
      (args) => git.repo !== null && stringArg(args, "path") !== undefined,
    ),
  ];
}

export function gitCommands(): readonly Command[] {
  const git = useGitStore();
  const store = useUiStore();
  return [
    gitWrite("ui.git.stage", "Stage Changes", (args) => git.stage(pathsArg(args)), hasPaths),
    gitWrite("ui.git.unstage", "Unstage Changes", (args) => git.unstage(pathsArg(args)), hasPaths),
    gitWrite(
      "ui.git.discard",
      "Discard Changes",
      (args) => {
        const paths = pathsArg(args);
        if (confirmed(args)) return git.discard(paths);
        store.overlay = { kind: "confirmGit", action: "discard", paths };
        return undefined;
      },
      hasPaths,
    ),
    ...changeCommands(git, store),
    commitCommand(git, store),
    ...historyCommands(git, store),
    ui(
      "ui.git.openFile",
      "Open File",
      (args) => {
        const path = stringArg(args, "path");
        if (path?.endsWith(".jsnb") === true) openFile(path, stringArg(args, "cell"), store);
      },
      (args) => stringArg(args, "path")?.endsWith(".jsnb") === true,
    ),
  ];
}
