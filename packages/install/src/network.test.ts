// The release fetches on a managed network, against local servers only: a release server over HTTPS whose certificate
// a throwaway authority signs (as a proxy that inspects TLS signs every site), trusted through NODE_EXTRA_CA_CERTS and
// refused without, with words that say what to set; a forwarding proxy named by HTTPS_PROXY or https_proxy, passed by
// for the hosts NO_PROXY names, and its refusals and absence said as such; a redirect followed to the file.
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import type { Socket } from "node:net";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import type { Duplex } from "node:stream";

import { testCertificates } from "@jsnb/test-tools/certificates";
import { releasesFolder, releaseTarget } from "@jsnb/test-tools/releases";
import { describe, expect, it, onTestFinished } from "vitest";

import { bypassesProxy, envProxy } from "./network.js";
import { readRelease } from "./release.js";

/** Listens on 127.0.0.1 until the test ends; its port. */
async function listening(server: Server): Promise<number> {
  const sockets = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => {
          resolve();
        });
      }),
  );
  const address = server.address();
  return typeof address === "object" && address ? address.port : 0;
}

/** The folder over HTTPS with `tls`; `/moved/<path>` redirects to `/<path>`. */
async function secureFolder(folder: string, tls: { cert: string; key: string }): Promise<string> {
  const handle = (request: IncomingMessage, response: ServerResponse) => {
    const path = new URL(request.url ?? "/", "https://127.0.0.1").pathname;
    if (path.startsWith("/moved/")) {
      response.writeHead(302, { location: path.slice("/moved".length) }).end();
      return;
    }
    const file = normalize(join(folder, decodeURIComponent(path)));
    if (!file.startsWith(`${folder}/`) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-length": String(statSync(file).size) });
    createReadStream(file).pipe(response);
  };
  return `https://127.0.0.1:${String(await listening(createSecureServer(tls, handle)))}`;
}

/** A forwarding proxy: each CONNECT goes to the port it names on 127.0.0.1, unless `refuse` answers it. */
async function fakeProxy(refuse?: number) {
  const heard: string[] = [];
  const server = createServer();
  server.on("connect", (request: IncomingMessage, client: Duplex) => {
    heard.push(request.url ?? "");
    if (refuse !== undefined) {
      client.end(`HTTP/1.1 ${String(refuse)} Refused\r\n\r\n`);
      return;
    }
    const port = Number((request.url ?? "").split(":").at(-1));
    const upstream = connect(port, "127.0.0.1", () => {
      onTestFinished(() => {
        upstream.destroy();
      });
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  return { url: `http://127.0.0.1:${String(await listening(server))}`, heard };
}

/** A release 0.2.0 over HTTPS signed by a throwaway authority, and that authority's certificate in a file. */
async function setUp() {
  const releases = await releasesFolder();
  onTestFinished(releases.remove);
  await releases.publish({ version: "0.2.0" });
  const { ca, server } = testCertificates(["releases.example.test"]);
  const base = await secureFolder(releases.base, server);
  const dir = await mkdtemp(join(tmpdir(), "nimbo-ca-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const caFile = join(dir, "company-ca.pem");
  await writeFile(caFile, ca);
  return { base, caFile };
}

const read = (base: string, env: Record<string, string>) =>
  readRelease(base, undefined, releaseTarget, "0.1.0", { env });

const reasonOf = async (reading: Promise<unknown>): Promise<string> => {
  try {
    await reading;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the read did not fail");
};

describe("a release server behind a proxy that inspects TLS", () => {
  it("is refused while its authority is not trusted, saying what to set, and read once NODE_EXTRA_CA_CERTS names it", async () => {
    const { base, caFile } = await setUp();
    const reason = await reasonOf(read(base, {}));
    expect(reason).toContain("The release server's certificate is not trusted");
    expect(reason).toContain("NODE_EXTRA_CA_CERTS=<its PEM file>");
    const found = await read(base, { NODE_EXTRA_CA_CERTS: caFile });
    expect(found.manifest.version).toBe("0.2.0");
    const moved = await read(`${base}/moved`, { NODE_EXTRA_CA_CERTS: caFile });
    expect(moved.manifest.version).toBe("0.2.0");
  });

  it("goes through the proxy HTTPS_PROXY or https_proxy names, and past it for a host NO_PROXY names", async () => {
    const { base, caFile } = await setUp();
    const proxy = await fakeProxy();
    const trusted = { NODE_EXTRA_CA_CERTS: caFile };
    await read(base, { ...trusted, HTTPS_PROXY: proxy.url });
    expect(proxy.heard.length).toBe(2);
    await read(base, { ...trusted, https_proxy: proxy.url });
    expect(proxy.heard.length).toBe(4);
    expect(proxy.heard.every((target) => base.endsWith(target))).toBe(true);
    await read(base, { ...trusted, HTTPS_PROXY: proxy.url, NO_PROXY: "localhost,127.0.0.1" });
    expect(proxy.heard.length).toBe(4);
  });

  it("says when the proxy refuses the tunnel or cannot be reached, and what to check", async () => {
    const { base, caFile } = await setUp();
    const refusing = await fakeProxy(407);
    expect(
      await reasonOf(read(base, { NODE_EXTRA_CA_CERTS: caFile, HTTPS_PROXY: refusing.url })),
    ).toContain(
      `The proxy ${refusing.url} refused the connection with HTTP 407 (ERR_PROXY_TUNNEL); put its credentials in HTTPS_PROXY`,
    );
    expect(await reasonOf(read(base, { HTTPS_PROXY: "http://127.0.0.1:9" }))).toContain(
      "The proxy http://127.0.0.1:9 could not be reached (ECONNREFUSED); check HTTPS_PROXY and NO_PROXY",
    );
  });
});

describe("the proxy the environment names", () => {
  it("is read as curl reads it: by protocol, in either case, unless NO_PROXY names the host", () => {
    const https = new URL("https://github.com/7sStudio/nimbo/releases");
    expect(envProxy(https, { HTTPS_PROXY: "proxy.corp:3128" })?.href).toBe(
      "http://proxy.corp:3128/",
    );
    expect(envProxy(https, { https_proxy: "http://proxy.corp:3128" })?.origin).toBe(
      "http://proxy.corp:3128",
    );
    expect(envProxy(https, { HTTP_PROXY: "http://proxy.corp:3128" })).toBeUndefined();
    expect(envProxy(https, { HTTPS_PROXY: "http://p:1", NO_PROXY: ".github.com" })).toBeUndefined();
    expect(envProxy(https, { HTTPS_PROXY: "http://p:1", no_proxy: "*" })).toBeUndefined();
    expect(bypassesProxy(new URL("https://objects.github.com:443/x"), "github.com:443")).toBe(true);
    expect(bypassesProxy(new URL("https://github.com/x"), "github.com:8443")).toBe(false);
  });
});
