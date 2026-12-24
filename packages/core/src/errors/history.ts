// Local history's own failures: a version it no longer keeps, and a history that cannot be used.
import { JsnbError } from "./jsnbError.js";

type Cause = { readonly cause?: unknown };

/** The version was never this notebook's, or is past what history keeps. */
export class VersionNotFound extends JsnbError {
  declare readonly data: { readonly version: number };
  constructor(data: { readonly version: number }) {
    super({
      name: "VersionNotFound",
      message: `History no longer has version ${String(data.version)} of this notebook. List the versions it has with history.list.`,
      data,
    });
  }
}

/** History's file cannot be opened or written; notebooks work without it. */
export class HistoryUnavailable extends JsnbError {
  declare readonly data: { readonly path: string };
  constructor(data: { readonly path: string }, options: Cause = {}) {
    super({
      name: "HistoryUnavailable",
      message: `Local history cannot be used: ${data.path} could not be opened. See .nimbo/logs/daemon.log.`,
      data,
      ...options,
    });
  }
}
