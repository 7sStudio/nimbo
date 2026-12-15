// Route matching across overlapping notebook prefixes and pre-body 404 short-circuit in answerRoute.
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

import type { Route, RouteRequest, RouteResponse } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import type { Log } from "../../events/log.js";
import { answerRoute } from "../../http/routes.js";
import type { Session } from "../session/session.js";
import { hasMatchingRoute, serveRoute } from "./serveRoute.js";

const silentLog: Log = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
  child: () => silentLog,
};

function fakeSession(
  ref: string,
  routes: readonly Route[],
  onHandle?: (req: RouteRequest) => RouteResponse,
): Session {
  const kernel = {
    routes: () => routes,
    handleRoute: (req: RouteRequest) =>
      Promise.resolve(
        onHandle?.(req) ?? {
          status: 200,
          headers: { "content-type": "text/plain" },
          body: Buffer.from(`${ref}:${req.method}:${req.path}`).toString("base64"),
        },
      ),
  };
  return {
    ref,
    context: {
      kernel: { live: () => kernel, pauses: undefined },
      log: silentLog,
    },
  } as unknown as Session;
}

const route = (method: string, path: string): Route => ({
  spec: `${method} ${path}`,
  method,
  path,
  url: `http://127.0.0.1:1/n/x${path}`,
  cell: "c_1",
  registeredAt: "2026-01-01T00:00:00.000Z",
  hits: 0,
});

describe("serveRoute and hasMatchingRoute", () => {
  it("does not let a longer-prefix notebook without a matching route shadow a parent notebook's route", async () => {
    const parent = fakeSession("api.nimbo.ts", [route("GET", "/users/list")]);
    const childWithoutRoute = fakeSession("api/users.nimbo.ts", []);
    const sessions = [parent, childWithoutRoute];

    expect(hasMatchingRoute(sessions, "GET", "/n/api/users/list")).toBe(true);
    expect(hasMatchingRoute(sessions, "HEAD", "/n/api/users/list")).toBe(true);
    expect(hasMatchingRoute(sessions, "POST", "/n/api/users/list")).toBe(false);

    const res = await serveRoute(
      sessions,
      { method: "GET", pathname: "/n/api/users/list", search: "", headers: {}, rawBody: "" },
      { signal: new AbortController().signal, timeoutMs: 5000 },
    );
    expect(res?.status).toBe(200);
    expect(Buffer.from(res?.body ?? "", "base64").toString("utf8")).toBe(
      "api.nimbo.ts:GET:/users/list",
    );
  });

  it("does not let a .jsnb without a route shadow a .nimbo.ts with an active route", () => {
    const jsnb = fakeSession("app.jsnb", []);
    const nimbo = fakeSession("app.nimbo.ts", [route("POST", "/hook")]);
    expect(hasMatchingRoute([jsnb, nimbo], "POST", "/n/app/hook")).toBe(true);
    expect(hasMatchingRoute([jsnb, nimbo], "GET", "/n/app/hook")).toBe(false);
  });
});

describe("answerRoute pre-body existence check", () => {
  it("returns 404 immediately without reading the request body when no route exists", async () => {
    let bodyRead = false;
    const req = new Readable({
      read() {
        bodyRead = true;
        this.push(Buffer.alloc(1024));
        this.push(null);
      },
    }) as unknown as IncomingMessage;
    req.method = "POST";
    req.headers = {};

    let status = 0;
    let payload = "";
    const res = {
      writableFinished: false,
      writeHead(code: number) {
        status = code;
        return this;
      },
      end(chunk?: Buffer | string) {
        payload = chunk === undefined ? "" : chunk.toString();
        return this;
      },
      once() {
        return this;
      },
    } as unknown as ServerResponse;

    let handleCalled = false;
    await answerRoute({
      request: req,
      response: res,
      url: new URL("http://127.0.0.1:4321/n/missing/route"),
      token: "tok",
      log: silentLog,
      routes: {
        exists: () => Promise.resolve(false),
        handle: () => {
          handleCalled = true;
          return Promise.resolve(undefined);
        },
      },
    });

    expect(status).toBe(404);
    expect(payload).toContain("No route");
    expect(bodyRead).toBe(false);
    expect(handleCalled).toBe(false);
  });
});
