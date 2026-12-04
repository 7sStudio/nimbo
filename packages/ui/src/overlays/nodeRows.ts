// How the Node pickers name a Node's source and path: terse tags, the home folder as ~.
import type { NodeSource } from "@jsnb/core";

/** A source as its tag reads. */
export const sourceNames: Readonly<Record<NodeSource, string>> = {
  daemon: "daemon",
  nvm: "nvm",
  fnm: "fnm",
  volta: "volta",
  asdf: "asdf",
  mise: "mise",
  n: "n",
  homebrew: "Homebrew",
  path: "PATH",
  "nvm-windows": "nvm",
  "program-files": "Program Files",
};

/** `path` with the home folder written ~. */
export const shortPath = (path: string): string =>
  path
    .replace(/^(?:\/Users|\/home)\/[^/]+(?=\/)/u, "~")
    .replace(/^[A-Z]:\\Users\\[^\\]+(?=\\)/iu, "~");
