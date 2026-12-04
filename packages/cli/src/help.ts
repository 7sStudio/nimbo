// `nimbo --help`: one line per shortcut, grouped by purpose, the registry's domains, the global flags, the exit codes
// and the environment; each command's own help has the rest.
import { commandsByDomain } from "./commands/names.js";
import type { Block } from "./io/helpPage.js";
import { blank, heading, names, note, rows, text } from "./io/helpPage.js";
import type { Shortcut } from "./shortcuts/shortcut.js";
import { shortcuts } from "./shortcuts/all.js";

const groups: readonly (readonly [string, readonly string[]])[] = [
  ["Notebooks:", ["open", "ls", "cat", "run", "outputs", "errors", "check", "export", "diff"]],
  ["Daemon:", ["serve", "stop", "status", "events"]],
  ["Packages and Node:", ["add", "search", "node", "sql"]],
  ["Setup:", ["config", "mcp", "upgrade", "uninstall", "doctor"]],
];

/** The shortcuts by group; one no group names still shows, under Other. */
function shortcutBlocks(): Block[] {
  const named = new Set(groups.flatMap(([, members]) => members));
  const other = shortcuts.filter((shortcut) => !named.has(shortcut.name)).map((s) => s.name);
  const byName = new Map(shortcuts.map((shortcut) => [shortcut.name, shortcut]));
  return [...groups, ["Other:", other] as const].flatMap(([title, members]) => {
    const listed = members
      .map((name) => byName.get(name))
      .filter((shortcut): shortcut is Shortcut => shortcut !== undefined);
    return listed.length === 0
      ? []
      : [
          heading(title),
          rows(
            listed.map((shortcut) => [shortcut.name, shortcut.summary]),
            2,
            Math.max(...shortcuts.map((shortcut) => shortcut.name.length)),
          ),
        ];
  });
}

/** The root help. */
export function rootHelp(): Block[] {
  return [
    text("nimbo: notebooks for JavaScript and TypeScript, from the command line"),
    heading("Usage:"),
    rows([
      ["nimbo <command> [arguments] [flags]", ""],
      ["nimbo <domain> <verb> [flags]", ""],
    ]),
    text(
      "nimbo alone, typed on a terminal in a workspace, opens its Home page in the browser; else it prints this help.",
      2,
    ),
    ...shortcutBlocks(),
    heading("Domains, generated from the command registry:"),
    names([...commandsByDomain().keys()]),
    note(
      "nimbo <domain> --help lists a domain's verbs. A verb is the registry's name in kebab-case: cell.outputQuery is nimbo cell output-query.",
      2,
    ),
    heading("Global flags:"),
    rows([
      [
        "--json",
        "print the output as one JSON document; errors go to stderr as { code, name, message, data }",
      ],
      ["-y, --yes", "skip the y/N question of a destructive command"],
      ["-h, --help", "help for nimbo, a shortcut, a domain or a command"],
      ["--version", "the CLI's version and API version"],
      ["--color=<when>", "auto (colour on a terminal, the default), always or never"],
      [
        "--flag=-…",
        "a value that starts with - (a markdown list, -1): --source='- item', --jq='-.a'",
      ],
    ]),
    heading("Exit codes:"),
    rows([
      ["0", "ok"],
      ["1", "a run ended in error"],
      ["2", "usage or invalid params"],
      ["3", "no daemon reachable"],
      ["4", "any other error"],
      ["130", "interrupted (Ctrl-C)"],
    ]),
    heading("Environment:"),
    rows([
      ["NIMBO_NOTEBOOK", "the notebook -n defaults to"],
      [
        "NIMBO_DAEMON_ENTRY",
        "the absolute path of the daemon entry to start instead of the installed one",
      ],
      [
        "NIMBO_UI_DIR",
        "the absolute path of a built UI folder the daemon serves instead of the installed one",
      ],
      ["NO_COLOR", "set and not empty: no colour (as with TERM=dumb)"],
      ["FORCE_COLOR", "colour even when not on a terminal; 0 turns colour off"],
    ]),
    blank,
    note("Run nimbo <command> --help for a command's arguments and flags."),
  ];
}
