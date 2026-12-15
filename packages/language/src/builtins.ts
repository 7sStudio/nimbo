// The built-in layers as TypeScript sees them: one virtual declaration file
// per realm, from the real signatures in kernel-node's builtinsLayer.ts and runtime-web's realm/builtins.ts.
// console and the timers are the realm's own globals, so they are not declared here.

/** The server built-ins a cell file imports from `nimbo:server` (kernel-node's layer, less console and the timers). */
export const serverBuiltinNames = [
  "env",
  "params",
  "display",
  "sql",
  "route",
  "routeUrl",
  "emit",
  "dispose",
  "require",
] as const;

/** The client built-ins a cell file imports from `nimbo:client` (runtime-web's layer, less the globals it wraps). */
export const clientBuiltinNames = ["env", "display", "dispose", "on"] as const;

/** A property key as TypeScript accepts it: an identifier as it is, anything else quoted. */
const key = (name: string): string =>
  /^[A-Za-z_$][\w$]*$/u.test(name) ? name : JSON.stringify(name);

/** `env`'s type: the names the daemon knows as string properties, `has`, and any other name as a string. */
function envType(names: readonly string[]): string {
  const known = names.map((name) => `readonly ${key(name)}: string;`).join(" ");
  return `{ readonly [name: string]: string } & { ${known} has(name: string): boolean }`;
}

/** The server realm's display built-in. */
const serverDisplay = `  export const display: {
    /** Shows HTML under the cell. */
    html(html: unknown): void;
    /** Shows a value as a JSON tree under the cell. */
    json(value: unknown): void;
    /** Shows rows as a grid under the cell; \`columns\` picks and orders the keys shown. */
    table(rows: readonly unknown[] | Readonly<Record<string, unknown>> | Map<unknown, unknown>, options?: { readonly columns?: readonly string[] }): void;
    /** Renders an interactive bar, line, area, scatter, or pie chart under the cell. */
    chart(
      rows: readonly unknown[] | Readonly<Record<string, unknown>> | Map<unknown, unknown>,
      options?: {
        readonly type?: "bar" | "line" | "area" | "scatter" | "pie";
        readonly x?: string;
        readonly y?: string | readonly string[];
        readonly stacked?: boolean;
        readonly title?: string;
        readonly height?: number;
      },
    ): void;
    /** Shows an image: bytes (a Buffer), a data: or https URL, SVG markup, or a file path in the workspace. */
    image(source: Uint8Array | ArrayBuffer | string, options?: { readonly mime?: string }): void;
    /** Renders a Mermaid diagram as a themed SVG via Pele. */
    mermaid(source: string): void;
    /** Inspects a Fetch Response or HTTP response object with status badge, redacted headers, and formatted body. */
    http(
      response:
        | Response
        | {
            readonly method?: string;
            readonly url?: string;
            readonly status: number;
            readonly statusText?: string;
            readonly durationMs?: number;
            readonly headers?: Readonly<Record<string, string>>;
            readonly body?: unknown;
          },
      options?: { readonly method?: string; readonly url?: string; readonly durationMs?: number },
    ): Promise<void>;
  };
  /** Zero-dependency in-memory SQL helper backed by Node's built-in \`node:sqlite\`. */
  export const sql: {
    (strings: TemplateStringsArray, ...values: readonly unknown[]): Record<string, unknown>[];
    /** Creates or replaces a SQLite table from an array of JS objects. */
    from(table: string, rows: readonly unknown[]): { readonly table: string; readonly rows: number };
    /** Loads a workspace \`.json\` or \`.csv\` file into a SQLite table. */
    load(table: string, filePath: string): { readonly table: string; readonly rows: number };
    /** Runs a parameterized SQL query and returns plain row objects. */
    query(statement: string, params?: readonly unknown[]): Record<string, unknown>[];
    /** Executes DDL/DML SQL statements. */
    exec(statement: string): void;
    /** Lists tables and row counts in the in-memory database. */
    tables(): readonly { readonly name: string; readonly rows: number }[];
  };`;

/** The declaration file of the server realm's built-ins. */
export function serverBuiltins(env: readonly string[]): string {
  return `/** A fetched body's JSON is untyped in server cells as lib.dom has it in client cells (Node's types say unknown). */
interface Body {
  json(): Promise<any>;
}
interface Response {
  json(): Promise<any>;
}
declare module "nimbo:server" {
  /** The workspace .env, re-read per run. Reading a name .env does not set throws EnvNotSet. */
  export const env: ${envType(env)};
  /** Run parameters passed via \`nimbo run --param key=val\` (frozen object, empty by default). */
  export const params: Readonly<Record<string, string | number | boolean>>;
${serverDisplay}
  /** The request a route's handler gets: the Fetch Request, its JSON body untyped as a webhook's payload is. */
  export interface RouteRequest extends Request {
    json(): Promise<any>;
  }
  /** Serves \`handler\` at \`/n/<notebook>/path\` for "METHOD /path"; returns a function that removes the route. */
  export function route(
    spec: string,
    handler: (
      req: RouteRequest,
    ) => Response | object | string | void | Promise<Response | object | string | void>,
  ): () => void;
  /** The public URL of a route path. */
  export function routeUrl(path: string): string;
  /** Sends plain data to the client cells listening with \`on(name, callback)\` in the open page; dropped when no page is open. */
  export function emit(name: string, data?: unknown): void;
  /** Registers a cleanup that runs before the cell runs again, and when it is deleted. */
  export function dispose(cleanup: () => unknown): void;
  /** \`createRequire\` of the workspace's package.json, for CommonJS packages. */
  export const require: NodeJS.Require;
}
`;
}

/** The declaration file of the client realm's built-ins, of the bridge's types and of `.vue` imports. */
export function clientBuiltins(env: readonly string[]): string {
  return `declare module "nimbo:client" {
  /** The public env: the names of secrets.publicNames only (PUBLIC_* and *_PUBLISHABLE_KEY unless changed). */
  export const env: ${envType(env)};
  export interface DisplayControl<T> {
    readonly value: T;
    readonly element: HTMLElement;
    onChange(listener: (value: T) => void): () => void;
    valueOf(): T;
  }
  export const display: {
    /** The cell's container, created once and emptied when the cell runs again. */
    div(): HTMLElement;
    /** Sets the container's HTML. */
    html(html: unknown): void;
    /** Replaces the container's content with a sandboxed iframe and returns it. */
    iframe(options?: { readonly src?: string; readonly height?: number }): HTMLIFrameElement;
    /** Renders a responsive SVG bar, line, area, scatter, or pie chart. */
    chart(
      data: readonly unknown[],
      options?: {
        readonly type?: "bar" | "line" | "area" | "scatter" | "pie";
        readonly x?: string;
        readonly y?: string | readonly string[];
        readonly stacked?: boolean;
        readonly title?: string;
        readonly width?: number;
        readonly height?: number;
        readonly color?: string;
      },
    ): SVGSVGElement;
    /** Renders a reactive range slider control; changing it automatically re-runs downstream dependent cells unless \`reactive: false\`. */
    slider(options?: {
      readonly label?: string;
      readonly min?: number;
      readonly max?: number;
      readonly step?: number;
      readonly value?: number;
      readonly reactive?: boolean;
      readonly onChange?: (value: number) => void;
    }): DisplayControl<number>;
    /** Renders a reactive input control; changing it automatically re-runs downstream dependent cells unless \`reactive: false\`. */
    input(options?: {
      readonly label?: string;
      readonly value?: string;
      readonly placeholder?: string;
      readonly type?: "text" | "number" | "search" | "email" | "url" | "date";
      readonly reactive?: boolean;
      readonly onChange?: (value: string) => void;
    }): DisplayControl<string>;
    /** Renders a reactive dropdown select control; changing it automatically re-runs downstream dependent cells unless \`reactive: false\`. */
    select(options: {
      readonly label?: string;
      readonly options: readonly string[];
      readonly value?: string;
      readonly reactive?: boolean;
      readonly onChange?: (value: string) => void;
    }): DisplayControl<string>;
    /** Renders a reactive checkbox control; changing it automatically re-runs downstream dependent cells unless \`reactive: false\`. */
    checkbox(options?: {
      readonly label?: string;
      readonly checked?: boolean;
      readonly reactive?: boolean;
      readonly onChange?: (value: boolean) => void;
    }): DisplayControl<boolean>;
    /** Renders a Mermaid diagram into the cell container as a themed SVG via Pele. */
    mermaid(source: string): HTMLElement;
    /** Mounts a React element into the cell container (using workspace \`react-dom/client\`) and unmounts it on re-run. */
    react(element: unknown): Promise<HTMLElement>;
  };
  /** Registers a cleanup that runs before the cell runs again, and when it is deleted. */
  export function dispose(cleanup: () => unknown): void;
  /** Calls \`callback\` with the data of each server \`emit(name, data)\`; returns a function that stops listening. The
   * listener ends when the cell runs again. \`on<T>\` types the data; with \`latest\` it gets only the newest event
   * of a burst. */
  export function on<T = any>(
    name: string,
    callback: (data: T) => void,
    options?: { readonly latest?: boolean },
  ): () => void;
}
declare module "*.vue" {
  import type { DefineComponent } from "vue";
  /** A Vue single-file component, compiled by the daemon; its props and emits are not typed here. */
  const component: DefineComponent<{}, {}, any>;
  export default component;
}
declare module "*.css" {
  /** A workspace stylesheet injected into the page by the daemon; default export is the raw CSS string. */
  const css: string;
  export default css;
}
declare module "nimbo:bridge" {
  /** A server export as a client cell receives it: class constructors cannot cross, functions become async, data crosses as it is. */
  export type Remote<T> = T extends abstract new (...args: any[]) => any
    ? never
    : T extends (...args: infer A) => infer R
      ? (...args: A) => Promise<Awaited<R>>
      : T;
  /** Preserves a single-signature generic function's type parameters across the bridge while linking to the server export. */
  export type RemoteGeneric<_Original, AsyncSig> = AsyncSig;
}
`;
}
