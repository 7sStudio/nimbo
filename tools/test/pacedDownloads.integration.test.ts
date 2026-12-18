// The paced downloads of the browser test server: a .wasm request under /@fs/ with the cookie gets the whole
// file in slices separated by deterministic `sleep(pauseMs)` calls, whatever revalidation it asked for; any other
// request goes on to the next handler with no sleeps scheduled. A real HTTP server, a real file, real fetch.
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, expect, it } from "vitest";

import type { PacedMiddleware } from "./pacedDownloads.js";
import { createPacedMiddleware, pace, pacedCookie, pacedMiddleware } from "./pacedDownloads.js";
import { withWorkspace } from "./workspace.js";

/** Runs `use` against a real HTTP server backed by `middleware`; answers the paths it passed on. */
async function serve(
  middleware: PacedMiddleware,
  use: (url: string) => Promise<void>,
): Promise<string[]> {
  const passed: string[] = [];
  const server = createServer((request, response) => {
    middleware(request, response, () => {
      passed.push(request.url ?? "");
      response.end("next");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const { port } = server.address() as AddressInfo;
    await use(`http://127.0.0.1:${String(port)}`);
  } finally {
    await new Promise((done) => server.close(done));
  }
  return passed;
}

/** A deterministic sleep scheduler that records each requested delay and pauses until `release()` is called. */
function createSleepGate() {
  const sleeps: number[] = [];
  let pending: (() => void) | undefined;
  const sleep = (ms: number): Promise<void> => {
    sleeps.push(ms);
    return new Promise<void>((resolve) => {
      pending = resolve;
    });
  };
  const release = (): void => {
    const next = pending;
    if (next === undefined) throw new Error("expected a pending sleep to release");
    pending = undefined;
    next();
  };
  return { sleeps, sleep, release, hasPending: () => pending !== undefined };
}

/** Reads from `reader` until at least `targetBytes` have been accumulated in `chunks`, returning the new total. */
async function readUntilBytes(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  chunks: Uint8Array[],
  currentBytes: number,
  targetBytes: number,
): Promise<number> {
  let total = currentBytes;
  while (total < targetBytes) {
    const read = await reader.read();
    if (read.done) break;
    chunks.push(read.value);
    total += read.value.byteLength;
  }
  return total;
}

describe("createPacedMiddleware", () => {
  it("answers a .wasm with the cookie whole, in exact slices separated by sleep(pauseMs), even to a revalidation", async () => {
    await withWorkspace(async (ws) => {
      const file = ws.path("engine.wasm");
      const sliceSize = 64 * 1024;
      const body = Buffer.from(
        Array.from({ length: pace.slices * sliceSize }, (_, index) => index % 251),
      );
      await writeFile(file, body);

      const gate = createSleepGate();
      const middleware = createPacedMiddleware({ sleep: gate.sleep });
      const received: Uint8Array[] = [];
      let deliveredSlices = 0;

      const passed = await serve(middleware, async (url) => {
        const response = await fetch(`${url}/@fs${file}`, {
          headers: { cookie: `other=1; ${pacedCookie}=1`, "if-none-match": '"x"' },
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("application/wasm");
        expect(response.headers.get("content-length")).toBe(String(body.length));
        expect(response.headers.get("cache-control")).toBe("no-store");

        const reader = response.body?.getReader();
        if (reader === undefined) throw new Error("expected response body stream");

        let totalBytes = 0;
        for (let slice = 0; slice < pace.slices; slice += 1) {
          const expectedBytes = (slice + 1) * sliceSize;
          totalBytes = await readUntilBytes(reader, received, totalBytes, expectedBytes);
          expect(totalBytes).toBe(expectedBytes);
          deliveredSlices += 1;

          if (slice < pace.slices - 1) {
            expect(gate.sleeps).toHaveLength(slice + 1);
            expect(gate.hasPending()).toBe(true);
            gate.release();
          }
        }

        const end = await reader.read();
        expect(end.done).toBe(true);
      });

      expect(passed).toEqual([]);
      expect(deliveredSlices).toBe(pace.slices);
      expect(gate.sleeps).toEqual(Array.from({ length: pace.slices - 1 }, () => pace.pauseMs));
      expect(Buffer.concat(received).equals(body)).toBe(true);
    });
  });

  it("uses the default timer sleep when none is injected and reassembles the file intact", async () => {
    await withWorkspace(async (ws) => {
      const file = ws.path("small.wasm");
      const body = Buffer.from(Array.from({ length: 1024 }, (_, index) => (index * 7) % 256));
      await writeFile(file, body);

      const middleware = createPacedMiddleware({ slices: 2, pauseMs: 1 });
      const passed = await serve(middleware, async (url) => {
        const response = await fetch(`${url}/@fs${file}`, {
          headers: { cookie: `${pacedCookie}=1` },
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("content-length")).toBe(String(body.length));
        const received = Buffer.from(await response.arrayBuffer());
        expect(received.equals(body)).toBe(true);
      });
      expect(passed).toEqual([]);
    });
  });
});

describe("pacedMiddleware's other requests", () => {
  it("passes on a request without the cookie, for another file, for a ?url module, or a .wasm not there with zero sleeps", async () => {
    await withWorkspace(async (ws) => {
      const file = ws.path("engine.wasm");
      await writeFile(file, Buffer.alloc(16, 1));
      const cookie = { headers: { cookie: `${pacedCookie}=1` } };
      const gate = createSleepGate();
      const middleware = createPacedMiddleware({ sleep: gate.sleep });

      const passed = await serve(middleware, async (url) => {
        for (const [path, init] of [
          [`/@fs${file}`, {}],
          [`/@fs${ws.path("page.js")}`, cookie],
          [`/engine.wasm`, cookie],
          [`/@fs${file}?url`, cookie],
          [`/@fs${ws.path("gone.wasm")}`, cookie],
        ] as const)
          expect(await (await fetch(`${url}${path}`, init)).text()).toBe("next");
      });
      expect(passed).toHaveLength(5);
      expect(gate.sleeps).toEqual([]);
    });
  });

  it("exports the default pacedMiddleware using real timers", async () => {
    await withWorkspace(async (ws) => {
      const file = ws.path("engine.wasm");
      await writeFile(file, Buffer.alloc(16, 1));
      const passed = await serve(pacedMiddleware, async (url) => {
        expect(await (await fetch(`${url}/@fs${file}`)).text()).toBe("next");
      });
      expect(passed).toHaveLength(1);
    });
  });
});
