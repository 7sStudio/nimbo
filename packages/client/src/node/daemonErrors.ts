// Shared daemon startup and discovery errors used by both the CLI and the MCP server.
import { JsnbError } from "@jsnb/core";

type Cause = { readonly cause?: unknown };

/** `.nimbo/server.json` is there but cannot be read (another user's, a folder): no daemon can be reached. */
export class ServerFileUnreadable extends JsnbError {
  declare readonly data: { readonly path: string; readonly code: string };
  constructor(data: { readonly path: string; readonly code: string }, options: Cause = {}) {
    const owner =
      data.code === "EACCES" || data.code === "EPERM"
        ? " It may belong to another user (a daemon started with sudo): stop that daemon as its user, or remove the file."
        : " Remove it if no daemon runs here.";
    super({
      name: "ServerFileUnreadable",
      message: `${data.path} cannot be read (${data.code}).${owner}`,
      data,
      ...options,
    });
  }
}

/** What the daemon's entry said or did when it did not start: its error line, else how it ended. */
export type StartFailure = {
  readonly workspace: string;
  /** The daemon's error name (`WorkspaceUnusable`, …), or `DaemonExited` when it printed none. */
  readonly reason: string;
  readonly exitCode: number | null;
  readonly signal: string | null;
};

const startFailedMessage = (data: StartFailure, said: string | undefined): string => {
  const how = data.signal === null ? `exit code ${String(data.exitCode)}` : `signal ${data.signal}`;
  return said === undefined
    ? `The nimbo daemon for ${data.workspace} ended (${how}) before it listened. Run nimbo serve there to see why.`
    : `The nimbo daemon for ${data.workspace} did not start: ${said}`;
};

/** The daemon a mutating command or tool started ended before its listening line. */
export class DaemonStartFailed extends JsnbError {
  declare readonly data: StartFailure;
  constructor(data: StartFailure, said?: string, options: Cause = {}) {
    super({ name: "DaemonStartFailed", message: startFailedMessage(data, said), data, ...options });
  }
}
