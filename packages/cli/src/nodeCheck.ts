// The Node the CLI runs on: 22 or later. Kept free of imports, since it runs before anything else loads.

const minimumMajor = 22;

/** The refusal for a Node older than 22, or undefined when `version` is recent enough. */
export function nodeTooOld(version: string, execPath: string): string | undefined {
  if (Number.parseInt(version, 10) >= minimumMajor) return undefined;
  return `This needs Node ${String(minimumMajor)} or later; it was started with Node ${version} (${execPath}). Run it with Node ${String(minimumMajor)} or newer.\n`;
}
