// A local HTTP synchronization barrier for server cell tests: a cell awaits `fetch(gate.url)`,
// resolving `gate.entered` on arrival and staying paused until the test calls `gate.release()`.
import type { ServerResponse } from "node:http";
import { createServer } from "node:http";

type Gate = {
  /** Loopback URL a server cell awaits via `await fetch(gate.url)`. */
  readonly url: string;
  /** Resolves once a request has arrived at the gate. */
  readonly entered: Promise<void>;
  /** Releases every waiter currently held and lets any subsequent request pass immediately. */
  readonly release: () => void;
};

/** Opens a loopback HTTP barrier and runs `work`, closing the server and connections in `finally`. */
export async function withGate<T>(work: (gate: Gate) => Promise<T>): Promise<T> {
  let released = false;
  const waiting = new Set<ServerResponse>();
  const arrived = Promise.withResolvers<true>();
  const server = createServer((_req, res) => {
    arrived.resolve(true);
    if (released) {
      res.writeHead(200).end("ok");
      return;
    }
    waiting.add(res);
    res.on("close", () => {
      waiting.delete(res);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("expected TCP address for test gate");
  }
  const release = (): void => {
    if (released) return;
    released = true;
    for (const res of waiting) res.writeHead(200).end("ok");
    waiting.clear();
  };
  const close = (): Promise<void> =>
    new Promise((resolve) => {
      for (const res of waiting) res.destroy();
      waiting.clear();
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
  try {
    return await work({
      url: `http://127.0.0.1:${String(address.port)}/`,
      entered: arrived.promise.then(() => undefined),
      release,
    });
  } finally {
    await close();
  }
}
