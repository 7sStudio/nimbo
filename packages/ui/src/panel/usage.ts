// How a cell uses what a side section lists, as code: the lines its info icon shows (Section's usage), and the
// expressions a row copies. Each line is code, then two spaces and a // comment that shows dim.
import { publicNameMatcher } from "@jsnb/core";

/** How a cell reads the .env value `name`: the env built-in, in a server cell for any name, in a client cell for a
 * public one alone. */
export const envExpression = (name: string): string => `env.${name}`;

/** Which .env names reach the page under the public names of secrets.publicNames: the client's env sees these and
 * nothing else. */
export const publicEnvName = (name: string, publicNames: readonly string[]): boolean =>
  publicNameMatcher(publicNames)(name);

/** How a cell imports the installed package `name`. */
export const importLine = (name: string): string => {
  const local = name
    .replace(/^@[^/]+\//u, "")
    .replace(/[^A-Za-z0-9_$]+(.)?/gu, (_, next?: string) =>
      next === undefined ? "" : next.toUpperCase(),
    );
  return `import ${/^[A-Za-z_$]/u.test(local) ? local : "pkg"} from "${name}";`;
};

export const usage = {
  secrets: [
    "env.STRIPE_SECRET_KEY  // server cell",
    "env.PUBLIC_SITE_URL    // client cell: public names only (secrets.publicNames)",
  ],
  packages: ['import Stripe from "stripe";  // server or client cell'],
  routes: [
    'route("GET /hello", () => new Response("hi"));  // server cell',
    'await fetch(routeUrl("/hello"));                // its address',
  ],
  bridge: [
    "export function greet(name) { … }  // server cell",
    'await greet("Ada");                 // client cell',
    'emit("tick", data);                 // server cell',
    'on("tick", (data) => { … });        // client cell',
  ],
  variables: [
    "const total = 3;         // server cell",
    "total + 1;               // other server cells",
    "export const total = 3;  // client cells too",
  ],
} as const satisfies Record<string, readonly string[]>;
