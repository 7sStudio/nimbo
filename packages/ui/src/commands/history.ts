// The local history commands of the page: the History view (of one cell, from the cell's menu), a version in the diff
// editor, a restore and its undo, and Clear History, which asks first.
import { useHistoryStore } from "../store/history.js";
import { useNotebookStore } from "../store/notebook.js";
import { useSessionStore } from "../store/socket.js";
import { useUiStore } from "../store/ui.js";
import type { Args, Command } from "./command.js";
import { stringArg, uiCommand as ui } from "./command.js";
import { consented } from "./consent.js";

const versionArg = (args: Args | undefined): number | undefined => {
  const value = args?.version;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
};

const cellsArg = (args: Args | undefined): readonly string[] | undefined => {
  const value = args?.cells;
  return Array.isArray(value) && value.length > 0
    ? value.filter((each) => typeof each === "string")
    : undefined;
};

export function historyCommands(): readonly Command[] {
  const store = useUiStore();
  const session = useSessionStore();
  const notebook = useNotebookStore();
  const history = useHistoryStore();
  const open = (cell: string | null): void => {
    history.cell = cell;
    history.query = "";
    store.openPlace({ region: "side", view: "history" });
  };
  return [
    ui("ui.history.open", "History", (args) => {
      open(stringArg(args, "cell") ?? null);
    }),
    ui(
      "ui.cell.history",
      "Cell History",
      () => {
        open(store.selected);
      },
      () => store.selected !== null,
    ),
    ui(
      "ui.history.diff",
      "Compare Version",
      (args) => {
        const version = versionArg(args);
        if (version === undefined) return;
        const cell = stringArg(args, "cell");
        store.closePalette();
        store.overlay = null;
        store.diff = {
          path: notebook.mirror.notebook?.path ?? session.notebook,
          kind: "history",
          version,
          against: args?.against === "now" ? "now" : "previous",
          ...(cell === undefined ? {} : { cell }),
        };
        store.page = "diff";
      },
      (args) => session.current !== null && versionArg(args) !== undefined,
    ),
    {
      ...ui(
        "ui.history.restore",
        "Restore Version",
        async (args) => {
          const version = versionArg(args);
          if (version !== undefined)
            await history.restore(version, cellsArg(args), args?.undoing === true);
        },
        (args) => session.current !== null && versionArg(args) !== undefined,
      ),
      writes: true,
    },
    {
      ...ui(
        "ui.history.clear",
        "Clear History…",
        async (args) => {
          if (consented(args)) {
            if ((await history.clear()) === undefined) return;
            if (store.page === "diff" && store.diff?.kind === "history") store.page = null;
            return;
          }
          store.closePalette();
          store.overlay = {
            kind: "confirmHistory",
            path: notebook.mirror.notebook?.path ?? session.notebook,
          };
        },
        () => session.current !== null,
      ),
      writes: true,
    },
  ];
}
