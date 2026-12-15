// Routes at /n/<name>/…: the open notebook whose route name (kernel-node's routeName, the
// ref without `.jsnb`) prefixes the path gets the request, the path below its name forwarded to its kernel with a
// timeout of the daemon's own and the caller's signal (the HTTP client went away). The path is compared in core's
// route form (routePath), so `/n/caf%c3%a9/…` and `/n/a,b/…` reach `café.jsnb` and `a,b.jsnb` as their route URLs do.
// No open notebook there, or no kernel running: no route (the caller answers 404). The kernel itself answers 404
// when no route matches.
import type { Route, RouteRequest, RouteResponse } from "@jsnb/core";
import { isPlainTextNotebook, routePath } from "@jsnb/core";
import type { NodeKernel } from "@jsnb/kernel-node";
import { routeName } from "@jsnb/kernel-node";

import { KernelRequestTimedOut, withTimeout } from "../../kernel/requests.js";
import type { Session } from "../session/session.js";

/** A route request as it arrives: the whole path below the daemon's root. */
export type RouteCall = Omit<RouteRequest, "path"> & { readonly pathname: string };

const text = (status: number, message: string): RouteResponse => ({
  status,
  headers: { "content-type": "text/plain; charset=utf-8" },
  body: Buffer.from(message).toString("base64"),
});

const tryRoutePath = (path: string): string | undefined => {
  try {
    return routePath(path);
  } catch {
    return undefined;
  }
};

const routeMatches = (route: Route, method: string, path: string): boolean => {
  const form = tryRoutePath(route.path);
  if (form !== path) return false;
  const upper = method.toUpperCase();
  const routeMethod = route.method.toUpperCase();
  return routeMethod === upper || (upper === "HEAD" && routeMethod === "GET");
};

type Candidate = {
  readonly session: Session;
  readonly path: string;
  readonly length: number;
  readonly plainText: boolean;
};

type ResolvedRoute = {
  readonly session: Session;
  readonly kernel: NodeKernel;
  readonly path: string;
};

/** Finds the longest-prefix open session whose live kernel actually registers a route for `method` and `pathname`. */
function resolveTarget(
  sessions: readonly Session[],
  method: string,
  pathname: string,
): ResolvedRoute | undefined {
  const form = tryRoutePath(pathname);
  if (form === undefined) return undefined;
  const candidates: Candidate[] = [];
  for (const session of sessions) {
    const prefix = `/n/${routeName(session.ref)}`;
    if (form === prefix || form.startsWith(`${prefix}/`)) {
      candidates.push({
        session,
        path: form.slice(prefix.length) || "/",
        length: prefix.length,
        plainText: isPlainTextNotebook(session.ref),
      });
    }
  }
  candidates.sort((a, b) => {
    if (b.length !== a.length) return b.length - a.length;
    if (a.plainText !== b.plainText) return a.plainText ? -1 : 1;
    return a.session.ref.localeCompare(b.session.ref);
  });
  for (const candidate of candidates) {
    const kernel = candidate.session.context.kernel.live();
    if (!kernel) continue;
    if (kernel.routes().some((route) => routeMatches(route, method, candidate.path))) {
      return { session: candidate.session, kernel, path: candidate.path };
    }
  }
  return undefined;
}

/** Whether any open notebook currently serves a route for `method` and `pathname`. */
export function hasMatchingRoute(
  sessions: readonly Session[],
  method: string,
  pathname: string,
): boolean {
  return resolveTarget(sessions, method, pathname) !== undefined;
}

/** The kernel's answer to `call`, a 504 past the timeout, a 502 when the kernel failed; undefined: no route there. */
export async function serveRoute(
  sessions: readonly Session[],
  call: RouteCall,
  waiting: { readonly signal: AbortSignal; readonly timeoutMs: number },
): Promise<RouteResponse | undefined> {
  const { signal, timeoutMs } = waiting;
  const found = resolveTarget(sessions, call.method, call.pathname);
  if (!found) return undefined;
  const { method, search, headers, rawBody } = call;
  const request = { method, path: found.path, search, headers, rawBody };
  try {
    return await withTimeout(
      "route",
      timeoutMs,
      (both) => found.kernel.handleRoute(request, { signal: both }),
      { caller: signal, pauses: found.session.context.kernel.pauses },
    );
  } catch (error) {
    if (error instanceof KernelRequestTimedOut) return text(504, error.message);
    if (signal.aborted) throw error;
    found.session.context.log.warn({ err: error }, "a route request failed in the kernel");
    return text(
      502,
      "The notebook's kernel could not answer this request. The details are in the daemon's log.",
    );
  }
}
