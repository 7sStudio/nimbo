// The page's workspace commands: install packages (the Packages panel's input and the Install buttons a
// MissingPackage run offers), remove one and cancel the run under way, set a secret and write a setting, through their stores, so the installing banner shows
// from the click and the secret names are read again after a set. All write: a view-only or closed tab refuses them
// (nothing writes there).
import { settingsKeys } from "@jsnb/core";
import { notebookExport, stripNotebookExtension } from "@jsnb/core";

import { useSettingsStore } from "../store/settings.js";
import { useSessionStore } from "../store/socket.js";
import { useUiStore } from "../store/ui.js";
import type { SecretFlagChange } from "../store/workspace.js";
import { useWorkspaceStore } from "../store/workspace.js";
import type { Args, Command } from "./command.js";
import { stringArg, uiCommand as ui } from "./command.js";

/** The `names` argument: the non-empty strings of an array, or none. */
const namesArg = (args: Args | undefined): readonly string[] => {
  const names = args?.names;
  return Array.isArray(names)
    ? names.filter((name): name is string => typeof name === "string" && name.trim() !== "")
    : [];
};

const keyArg = (args: Args | undefined) =>
  settingsKeys.find((key) => key === stringArg(args, "key"));
const scopeArg = (args: Args | undefined) =>
  stringArg(args, "scope") === "user" ? "user" : "workspace";

/** Install, remove and cancel the run under way: one run at a time, as the daemon runs them. */
function packageCommands(workspace: ReturnType<typeof useWorkspaceStore>): readonly Command[] {
  const free = (args: Args | undefined) =>
    namesArg(args).length > 0 && workspace.installing === null;
  return [
    ui(
      "ui.packages.install",
      "Install packages",
      (args) => workspace.addPackages(namesArg(args)),
      free,
    ),
    ui(
      "ui.packages.remove",
      "Remove packages",
      (args) => workspace.removePackages(namesArg(args)),
      free,
    ),
    ui(
      "ui.packages.cancel",
      "Cancel the package install",
      () => workspace.cancelPackages(),
      () => workspace.installing !== null,
    ),
  ].map((command) => ({ ...command, writes: true }));
}

/** The `live`, `public`, `show` and `note` arguments given. */
function flagsArg(args: Args | undefined): SecretFlagChange {
  const flag = (key: string) => (typeof args?.[key] === "boolean" ? { [key]: args[key] } : {});
  const note = stringArg(args, "note");
  return {
    ...flag("live"),
    ...flag("public"),
    ...flag("show"),
    ...(note === undefined ? {} : { note }),
  };
}

/** Set a secret (its value with flags), change its flags alone, accept its pending flags, remove it. */
function secretCommands(workspace: ReturnType<typeof useWorkspaceStore>): readonly Command[] {
  const named = (args: Args | undefined) => stringArg(args, "name") !== undefined;
  const name = (args: Args | undefined) => stringArg(args, "name") ?? "";
  return [
    ui(
      "ui.secrets.set",
      "Set a secret",
      (args) => workspace.setSecret(name(args), stringArg(args, "value") ?? "", flagsArg(args)),
      (args) => named(args) && stringArg(args, "value") !== undefined,
    ),
    ui(
      "ui.secrets.flag",
      "Change a secret's flags",
      (args) => workspace.flagSecret(name(args), flagsArg(args)),
      named,
    ),
    ui(
      "ui.secrets.accept",
      "Accept a secret's pending flags",
      (args) => workspace.acceptSecret(name(args)),
      named,
    ),
    ui("ui.secrets.remove", "Remove a secret", (args) => workspace.removeSecret(name(args)), named),
  ].map((command) => ({ ...command, writes: true }));
}

function downloadFile(name: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
}

/** File > Export: HTML (full, App Mode, or code-only), Markdown (.md), and standalone TypeScript (.ts). */
function exportCommands(): readonly Command[] {
  const session = useSessionStore();
  const store = useUiStore();
  const enabled = () => session.current !== null;

  const make = (
    id: string,
    title: string,
    options: {
      readonly format: "html" | "htmlApp" | "htmlCode" | "ts" | "markdown";
      readonly outputs: boolean;
      readonly app: boolean;
      readonly suffix: string;
      readonly mime: string;
    },
  ): Command =>
    ui(
      id,
      title,
      async () => {
        const { client, notebook } = session.session();
        try {
          const result = await client.call(notebookExport, {
            notebook,
            format: options.format,
            outputs: options.outputs,
            app: options.app,
          });
          const stem = stripNotebookExtension(notebook.split("/").pop() ?? "notebook");
          const name = `${stem}${options.suffix}`;
          const content =
            options.format === "ts"
              ? (result.ts ?? "")
              : options.format === "markdown"
                ? (result.markdown ?? "")
                : result.html;
          downloadFile(name, content, options.mime);
          store.toast({ kind: "success", title: `Exported ${name}` });
        } catch (error) {
          store.toast({
            kind: "error",
            title: "Export failed",
            text: error instanceof Error ? error.message : String(error),
          });
        }
      },
      enabled,
    );

  return [
    make("ui.notebook.exportHtml", "Export as HTML (Full Notebook)", {
      format: "html",
      outputs: true,
      app: false,
      suffix: ".html",
      mime: "text/html",
    }),
    make("ui.notebook.exportAppHtml", "Export as HTML (App Mode — Outputs Only)", {
      format: "htmlApp",
      outputs: true,
      app: true,
      suffix: ".app.html",
      mime: "text/html",
    }),
    make("ui.notebook.exportCodeHtml", "Export as HTML (Code Only)", {
      format: "htmlCode",
      outputs: false,
      app: false,
      suffix: ".code.html",
      mime: "text/html",
    }),
    make("ui.notebook.exportMarkdown", "Export as Markdown (.md)", {
      format: "markdown",
      outputs: true,
      app: false,
      suffix: ".md",
      mime: "text/markdown",
    }),
    make("ui.notebook.exportTs", "Export as TypeScript Script (.ts)", {
      format: "ts",
      outputs: false,
      app: false,
      suffix: ".ts",
      mime: "text/typescript",
    }),
  ];
}

function appModeCommand(): Command {
  const session = useSessionStore();
  return ui(
    "ui.appMode.open",
    "Open notebook in App Mode (markdown and live outputs only)",
    () => {
      const params = new URLSearchParams(location.search);
      params.set("app", "1");
      location.assign(`${location.pathname}?${params.toString()}`);
    },
    () => session.current !== null,
  );
}

export function workspaceCommands(): readonly Command[] {
  const workspace = useWorkspaceStore();
  const settings = useSettingsStore();
  return [
    ...exportCommands(),
    appModeCommand(),
    {
      ...ui(
        "ui.settings.set",
        "Write a setting",
        (args) => {
          const key = keyArg(args);
          return key === undefined ? undefined : settings.set(key, args?.value, scopeArg(args));
        },
        (args) => keyArg(args) !== undefined && args !== undefined && "value" in args,
      ),
      writes: true,
    },
    ...packageCommands(workspace),
    ...secretCommands(workspace),
  ];
}
