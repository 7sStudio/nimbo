// Whether the CLI colours a stream, decided in one place, and the styles it paints with: the 16 basic colours, bold
// and dim only, so the terminal's theme picks the hues.
import { styleText } from "node:util";

import { InvalidArguments } from "../errors/cli.js";
import type { Io } from "./io.js";

/** Wraps `text` in the SGR `code` (`"2"`, `"1;31"`), or returns it as it is when colour is off. */
export type Paint = (code: string, text: string) => string;

export const sgr = {
  bold: "1",
  dim: "2",
  red: "31",
  green: "32",
  yellow: "33",
  cyan: "36",
  boldRed: "1;31",
} as const;

/**
 * `--color=always|never` first; then `FORCE_COLOR` (`0` or `false` turns colour off, any other value on, as Node's
 * own streams read it); then `NO_COLOR` set and non-empty (no-color.org) or `TERM=dumb` turn it off; else colour
 * when the stream is a terminal.
 */
export function colourOn(
  io: Pick<Io, "env" | "outputIsTTY" | "errorIsTTY" | "colour">,
  stream: "stdout" | "stderr",
): boolean {
  if (io.colour !== undefined) return io.colour === "always";
  const force = io.env.FORCE_COLOR;
  if (force !== undefined) return force !== "0" && force !== "false";
  if (io.env.NO_COLOR !== undefined && io.env.NO_COLOR !== "") return false;
  if (io.env.TERM === "dumb") return false;
  return (stream === "stdout" ? io.outputIsTTY : io.errorIsTTY) === true;
}

export const painter =
  (on: boolean): Paint =>
  (code, text) =>
    on && text !== "" ? `\u001b[${code}m${text}\u001b[0m` : text;

/** The styles of help pages and labels, each the text itself when colour is off. */
export type Styles = {
  readonly strong: (text: string) => string;
  readonly dim: (text: string) => string;
  readonly accent: (text: string) => string;
  readonly error: (text: string) => string;
};

type Format = Parameters<typeof styleText>[0];

export function stylesOf(on: boolean): Styles {
  // colourOn has decided already, from the Io rather than the process's own streams styleText would check
  const style =
    (format: Format) =>
    (text: string): string =>
      on && text !== "" ? styleText(format, text, { validateStream: false }) : text;
  return {
    strong: style("bold"),
    dim: style("dim"),
    accent: style("cyan"),
    error: style(["bold", "red"]),
  };
}

const colourChoices = new Set(["auto", "always", "never"]);

/**
 * `--color[=auto|always|never]` taken out of the arguments wherever it stands before `--`; bare `--color` is
 * `always`, and the last one given wins.
 */
export function takeColourFlag(argv: readonly string[]): {
  readonly argv: readonly string[];
  readonly colour?: "always" | "never";
} {
  const end = argv.indexOf("--");
  const head = end === -1 ? argv : argv.slice(0, end);
  let choice: string | undefined;
  const rest = head.filter((arg) => {
    if (arg !== "--color" && !arg.startsWith("--color=")) return true;
    choice = arg === "--color" ? "always" : arg.slice("--color=".length);
    if (!colourChoices.has(choice)) {
      throw new InvalidArguments(
        { argument: arg, command: "" },
        `--color takes auto, always or never, not ${choice === "" ? "nothing" : choice}.`,
      );
    }
    return false;
  });
  const kept = end === -1 ? rest : [...rest, ...argv.slice(end)];
  return choice === "always" || choice === "never"
    ? { argv: kept, colour: choice }
    : { argv: kept };
}
