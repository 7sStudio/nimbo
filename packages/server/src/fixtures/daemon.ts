// The daemon harness of @jsnb/test-tools/daemon bound to this package's own startServer, for the
// server's tests. Authentic `client: "ui"` connections fetch the daemon's page cookie from `/ui/?token=`
// and attach `Cookie` + `Origin`, matching a real browser tab.
import type {
  Connected as ConnectedBase,
  Daemon as DaemonOf,
  DaemonOptions as DaemonOptionsOf,
  Declaration,
  SocketDeclaration,
} from "@jsnb/test-tools/daemon";
import type { EventEnvelope, EventOf, EventType } from "@jsnb/core";
import { connectDaemon as connectBase, daemonHarness } from "@jsnb/test-tools/daemon";
import { WebSocket as WsSocket } from "ws";

import type { ServerOptions } from "../options.js";
import type { RunningServer } from "../server.js";
import { startServer } from "../server.js";
import { pageCookie } from "./raw.js";

export type Connected = ConnectedBase;
export type Daemon = DaemonOf<RunningServer>;
export type DaemonOptions = DaemonOptionsOf<ServerOptions>;

type OpenSocket = NonNullable<SocketDeclaration["openSocket"]>;
type SocketClient = ReturnType<Daemon["socket"]>;

type HeaderedFactory = (headers: Readonly<Record<string, string>>) => OpenSocket;
const droppableFactories = new WeakMap<OpenSocket, HeaderedFactory>();

/** Decodes ws RawData to a UTF-8 string without relying on Object.prototype.toString. */
function rawText(data: Buffer | ArrayBuffer | Buffer[]): string {
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}

/** Opens a `ws` socket with explicit request headers (cookie, origin) for Node-hosted UI test clients. */
function openWithHeaders(headers: Readonly<Record<string, string>>): OpenSocket {
  return (url, events) => {
    const socket = new WsSocket(url, { headers: { ...headers } });
    socket.on("open", () => {
      events.open();
    });
    socket.on("message", (data, isBinary) => {
      events.message(isBinary ? data : rawText(data));
    });
    socket.on("close", (code) => {
      events.close(code);
    });
    socket.on("error", () => undefined);
    return {
      send: (text) => {
        socket.send(text);
      },
      close: (code) => {
        socket.close(code);
      },
    };
  };
}

/** A socket opener whose live socket a test can drop, supporting authenticated `client: "ui"` headers. */
export function droppableSocket(): { readonly openSocket: OpenSocket; readonly drop: () => void } {
  let current: WsSocket | undefined;
  const make = (headers: Readonly<Record<string, string>>): OpenSocket => {
    return (url, events) => {
      const socket = new WsSocket(url, { headers: { ...headers } });
      current = socket;
      socket.on("open", () => {
        events.open();
      });
      socket.on("message", (data, isBinary) => {
        events.message(isBinary ? data : rawText(data));
      });
      socket.on("close", (code) => {
        events.close(code);
      });
      socket.on("error", () => undefined);
      return {
        send: (text) => {
          socket.send(text);
        },
        close: (code) => {
          socket.close(code);
        },
      };
    };
  };
  const openSocket = make({});
  droppableFactories.set(openSocket, make);
  return {
    openSocket,
    drop: () => {
      current?.close(4000);
    },
  };
}

/** Fetches this daemon's page cookie via `/ui/?token=`, just like a browser tab's first navigation. */
async function uiHeadersFor(daemon: {
  readonly url: string;
  readonly token: string;
}): Promise<Readonly<Record<string, string>>> {
  const port = Number(new URL(daemon.url).port);
  const cookie = await pageCookie(port, daemon.token);
  return { cookie, origin: daemon.url };
}

function wrapUiSocket(
  baseSocket: (declaration?: SocketDeclaration) => SocketClient,
  uiHeaders: Readonly<Record<string, string>>,
): (declaration?: SocketDeclaration) => SocketClient {
  return (declaration: SocketDeclaration = {}) => {
    if (declaration.client !== "ui") return baseSocket(declaration);
    const factory =
      declaration.openSocket === undefined
        ? undefined
        : droppableFactories.get(declaration.openSocket);
    const openSocket =
      factory !== undefined
        ? factory(uiHeaders)
        : (declaration.openSocket ?? openWithHeaders(uiHeaders));
    return baseSocket({ ...declaration, openSocket });
  };
}

function uiEventRecorder(): Connected["events"] & {
  readonly push: (event: EventEnvelope) => void;
} {
  const seen: EventEnvelope[] = [];
  let waiters: {
    readonly accept: (event: EventEnvelope) => boolean;
    readonly resolve: (event: EventEnvelope) => void;
  }[] = [];
  const isOf = <T extends EventType>(type: T, event: EventEnvelope): event is EventOf<T> =>
    event.type === type;
  return {
    push: (event) => {
      seen.push(event);
      const ready = waiters.filter((waiter) => waiter.accept(event));
      waiters = waiters.filter((waiter) => !ready.includes(waiter));
      for (const waiter of ready) waiter.resolve(event);
    },
    all: () => seen,
    until: (type, accept = () => true, timeoutMs = 10_000) =>
      new Promise((resolve, reject) => {
        const matches = (event: EventEnvelope): event is EventOf<typeof type> =>
          isOf(type, event) && accept(event);
        const found = seen.find(matches);
        if (found) {
          resolve(found);
          return;
        }
        const timer = setTimeout(() => {
          reject(new Error(`no ${type} event within ${String(timeoutMs)} ms`));
        }, timeoutMs);
        waiters.push({
          accept: matches,
          resolve: (event) => {
            clearTimeout(timer);
            if (matches(event)) resolve(event);
          },
        });
      }),
  };
}

/** Connects to the daemon at `url` with `token`; authenticates `client: "ui"` with the page cookie. */
export async function connectDaemon(
  daemon: { readonly url: string; readonly token: string },
  declaration: Declaration = {},
): Promise<Connected> {
  const uiHeaders = await uiHeadersFor(daemon);
  if (declaration.client === "ui") {
    const base = await connectBase(daemon, { ...declaration, client: "cli" });
    base.client.close();
    const socket = wrapUiSocket(base.socket, uiHeaders);
    const uiClient = socket({
      client: "ui",
      ...(declaration.agent === undefined ? {} : { agent: declaration.agent }),
    });
    const events = uiEventRecorder();
    const ignore = (): undefined => undefined;
    await uiClient.subscribeWorkspace({ onEvent: events.push, onGap: ignore, onError: ignore });
    return { ...base, client: uiClient, events, socket };
  }
  const base = await connectBase(daemon, declaration);
  return { ...base, socket: wrapUiSocket(base.socket, uiHeaders) };
}

const baseHarness = daemonHarness<ServerOptions, RunningServer>((defaults, options) =>
  startServer({ ...defaults, ...options }),
);

async function wrapDaemon(daemon: Daemon): Promise<Daemon> {
  const uiHeaders = await uiHeadersFor(daemon);
  return { ...daemon, socket: wrapUiSocket(daemon.socket, uiHeaders) };
}

export const startDaemon: typeof baseHarness.startDaemon = async (ws, options) =>
  wrapDaemon(await baseHarness.startDaemon(ws, options));

export const withDaemon: typeof baseHarness.withDaemon = (fn, options) =>
  baseHarness.withDaemon(async (daemon, ws) => fn(await wrapDaemon(daemon), ws), options);
