// A notebook's name in the daemon's URLs: its ref without extension for routes
// (`/n/<name>/…`), and its page path under `/ui/<name>` (`sub dir/demo.jsnb` → `sub%20dir/demo`,
// `sub dir/demo.nimbo.ts` → `sub%20dir/demo.nimbo.ts`).
// The page's path writes a segment named `out` as `%6Fut`, so a notebook inside a folder named out never reads as
// the output tab `/ui/<name>/out/<execution>/<index>` of another; browsers keep the escape as written.
import type { NotebookRef } from "./ids.js";

/** Supported notebook file extensions: canonical plain-text `.nimbo.ts` and legacy JSON `.jsnb`. */
export const notebookExtensions = [".nimbo.ts", ".jsnb"] as const;

export const isPlainTextNotebook = (path?: string): boolean => path?.endsWith(".nimbo.ts") === true;

export const isNotebookFile = (name: string): boolean =>
  (name.endsWith(".nimbo.ts") && name.length > ".nimbo.ts".length) ||
  (name.endsWith(".jsnb") && name.length > ".jsnb".length);

export const stripNotebookExtension = (ref: string): string =>
  ref.replace(/(?:\.nimbo\.ts|\.jsnb)$/u, "");

/** The name of `ref` in `/n/<name>/…`. */
export const notebookName = (ref: NotebookRef): string =>
  stripNotebookExtension(ref).split("/").map(encodeURIComponent).join("/");

/** The output tab's marker segment, `/ui/<name>/out/<execution>/<index>`. */
const outputMarker = "out";

/**
 * The name of `ref` in its page's path `/ui/<name>`: legacy `.jsnb` omits its suffix, plain-text `.nimbo.ts`
 * keeps it so both can coexist cleanly; each segment named `out` is written `%6Fut` so it never collides with
 * the output tab marker.
 */
export const notebookPageName = (ref: NotebookRef): string => {
  const path = isPlainTextNotebook(ref) ? ref : ref.replace(/\.jsnb$/u, "");
  return path
    .split("/")
    .map(encodeURIComponent)
    .map((segment) => (segment === outputMarker ? "%6Fut" : segment))
    .join("/");
};
