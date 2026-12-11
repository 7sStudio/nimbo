// The page's address: the daemon serves the notebook's page at /ui/<name>?token=… and its
// output tab at /ui/<name>/out/<execution>/<index>, where <name> is core's notebookPageName (the ref without `.jsnb`, each
// `/`-separated segment URI-encoded, a segment named out written `%6Fut` so it never reads as the tab's marker); the
// token authenticates the socket's upgrade. /ui/ with no name is the Home page:
// the workspace's notebooks, no notebook of its own.
import { notebookPageName } from "@jsnb/core";

export type PageAddress = {
  /** The daemon's origin, where /rpc is. */
  readonly url: string;
  readonly token: string;
  /** The notebook the page shows, as the API names it (`sub dir/demo.jsnb`); "" on the Home page. */
  readonly notebook: string;
  /** Set on the Home page, /ui/ with no name. */
  readonly home?: true;
  /** Set on the output tab. */
  readonly output?: { readonly execution: string; readonly index: number };
  /** Set on a debug window's notebook view (`?watch`), which gets its token from the daemon, not from the address. */
  readonly watch?: true;
  /** Set in App Mode (`?app`): renders only markdown and live outputs without notebook editor chrome. */
  readonly app?: true;
};

type Where = Pick<Location, "origin" | "pathname" | "search">;

/** The output tab's tail of the path, `out/<execution>/<index>`; undefined when the path does not end with one. */
function outputOf(parts: readonly string[]): PageAddress["output"] {
  const [out, execution, index] = parts.slice(-3);
  const position = Number(index);
  if (parts.length < 4 || out !== "out" || execution === undefined) return undefined;
  if (!/^\d+$/u.test(index ?? "") || !Number.isSafeInteger(position)) return undefined;
  return { execution: decodeURIComponent(execution), index: position };
}

/** The segments of `name` decoded back into the notebook's ref; undefined for a malformed escape. */
function refOf(name: readonly string[]): string | undefined {
  try {
    const joined = name.map(decodeURIComponent).join("/");
    if (joined.endsWith(".nimbo.ts") || joined.endsWith(".jsnb")) return joined;
    return `${joined}.jsnb`;
  } catch {
    return undefined; // a malformed escape names no notebook
  }
}

const tokenKey = (origin: string): string => `nimbo:token:${origin}`;

/** Reads the page's address from `location`; falls back to `storage` once `?token=` has been stripped from the URL. */
export function pageAddress(
  where: Where,
  storage?: Pick<Storage, "getItem">,
): PageAddress | undefined {
  const [root, ...parts] = where.pathname.split("/").filter((part) => part !== "");
  if (root !== "ui") return undefined;
  const params = new URLSearchParams(where.search);
  const token = params.get("token") ?? storage?.getItem(tokenKey(where.origin)) ?? "";
  const page = { url: where.origin, token };
  if (parts.length === 0) return { ...page, notebook: "", home: true };
  const output = outputOf(parts);
  const notebook = refOf(output === undefined ? parts : parts.slice(0, -3));
  if (notebook === undefined || notebook === ".jsnb" || notebook === ".nimbo.ts") return undefined;
  const base = { ...page, notebook };
  if (output !== undefined) return { ...base, output };
  return {
    ...base,
    ...(params.has("watch") ? { watch: true as const } : {}),
    ...(params.has("app") ? { app: true as const } : {}),
  };
}

/** Saves a query token into sessionStorage and removes `token` from the address bar so it never leaks in history. */
export function absorbUrlToken(
  where: Pick<Location, "origin" | "pathname" | "search" | "hash">,
  storage: Pick<Storage, "setItem">,
  replace: (url: string) => void,
): void {
  const params = new URLSearchParams(where.search);
  const token = params.get("token");
  if (token === null || token === "") return;
  try {
    storage.setItem(tokenKey(where.origin), token);
  } catch {
    return; // private mode or blocked storage: keep token in URL so reloads still authenticate
  }
  params.delete("token");
  const rest = params.toString();
  replace(`${where.pathname}${rest === "" ? "" : `?${rest}`}${where.hash}`);
}

/** The address of `notebook`'s page from the page at `where`, its token carried in the same query. */
export const notebookPageUrl = (notebook: string, where: Pick<Location, "search">): string =>
  `/ui/${notebookPageName(notebook)}${where.search}`;

/** The address of the Home page from the page at `where`, its token carried in the same query. */
export const homePageUrl = (where: Pick<Location, "search">): string => `/ui/${where.search}`;
