// packages.search against FAKES of the registry, local HTTP and HTTPS servers started here (the real registry is never
// contacted), and a local forwarding proxy: through the daemon, with the registry the workspace's .npmrc names (or the
// packages.searchRegistry setting), the request carries the query, the paging, generic headers and the credentials
// .npmrc holds for that registry only, and the answer comes back as plain text: links that are not http or https
// dropped, markup kept as the text it is, control characters gone, a version that is not semantic left out, results
// without a valid name dropped. A path or a URL as the query is refused before anything is sent. Straight on the
// search: a certificate signed by a throwaway authority is trusted through cafile, NODE_EXTRA_CA_CERTS or
// strict-ssl=false and refused without; a proxy of .npmrc or of the environment is used unless noproxy names the host;
// a registry demanding a token gets the nearest one .npmrc holds for it; one without a search endpoint is asked for the
// exact name; a registry that answers slowly, too much, not JSON, another shape, an error status, a redirect, or not at
// all, is PackageSearchFailed with a message to show, which never holds a credential. In a yarn workspace, .yarnrc.yml
// names the registry, its CA, its proxy and its credentials in place of .npmrc, each token to its own registry only.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import type { Socket } from "node:net";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";

import { describe, expect, it, onTestFinished } from "vitest";

import { testCertificates } from "../../fixtures/certificates.js";
import { withDaemon } from "../../fixtures/daemon.js";
import { registryAccess } from "./registry.js";
import { PackageSearchFailed, searchPackages, searchUserAgent } from "./search.js";

type Heard = {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
};

type Answer = (response: ServerResponse, request: IncomingMessage) => void;

/** Listens on 127.0.0.1 until the test ends; its port. A tunnel's sockets are the server's no more, so they are
 * destroyed by hand. */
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
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  );
  const address = server.address();
  return typeof address === "object" && address ? address.port : 0;
}

/** A fake registry answering every request with `answer`; what it heard, and its URL. */
async function fakeRegistry(answer: Answer, tls?: { readonly cert: string; readonly key: string }) {
  const heard: Heard[] = [];
  const handle = (request: IncomingMessage, response: ServerResponse) => {
    heard.push({ method: request.method ?? "", url: request.url ?? "", headers: request.headers });
    answer(response, request);
  };
  const server = tls === undefined ? createServer(handle) : createSecureServer(tls, handle);
  const port = await listening(server);
  return {
    url: `${tls === undefined ? "http" : "https"}://127.0.0.1:${String(port)}`,
    port,
    heard,
  };
}

/** A forwarding proxy: each CONNECT goes to `target`'s port on 127.0.0.1 whatever host it names, unless `refuse`
 * answers it. What it heard, and its port. */
async function fakeProxy(target: number, refuse?: number) {
  const heard: Heard[] = [];
  const server = createServer();
  server.on("connect", (request: IncomingMessage, client: Duplex) => {
    heard.push({ method: "CONNECT", url: request.url ?? "", headers: request.headers });
    if (refuse !== undefined) {
      client.end(`HTTP/1.1 ${String(refuse)} Refused\r\n\r\n`);
      return;
    }
    const upstream = connect(target, "127.0.0.1", () => {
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
  return { port: await listening(server), heard };
}

/** A folder until the test ends. */
async function folder(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "nimbo-registry-"));
  onTestFinished(() => rm(path, { recursive: true, force: true }));
  return path;
}

/** How a workspace whose .npmrc is `npmrc` reaches its registry, with `env` as the whole environment and an empty
 * home, so the machine's own configuration never applies. */
async function accessOf(
  npmrc: string,
  options: {
    readonly env?: Record<string, string>;
    readonly setting?: string;
    readonly files?: Record<string, string>;
  } = {},
) {
  const root = await folder();
  await writeFile(join(root, ".npmrc"), npmrc);
  for (const [name, text] of Object.entries(options.files ?? {}))
    await writeFile(join(root, name), text);
  return registryAccess({
    root,
    env: options.env ?? {},
    home: await folder(),
    ...(options.setting === undefined ? {} : { setting: options.setting }),
  });
}

const json =
  (body: unknown): Answer =>
  (response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };

const status =
  (code: number): Answer =>
  (response) => {
    response.writeHead(code);
    response.end();
  };

const object = (pkg: Record<string, unknown>, weekly?: number) => ({
  package: pkg,
  ...(weekly === undefined ? {} : { downloads: { weekly, monthly: weekly * 4 } }),
});

const answer = {
  total: 3,
  objects: [
    object(
      {
        name: "date-fns",
        version: "4.4.0",
        description: "Modern JavaScript date utility library",
        keywords: ["date", "time"],
        date: "2026-05-29T23:23:42.628Z",
        links: {
          npm: "https://www.npmjs.com/package/date-fns",
          homepage: "javascript:alert(1)",
          repository: "https://github.com/date-fns/date-fns",
        },
        publisher: { username: "someone", email: "someone@example.com" },
      },
      125_000_000,
    ),
    object({
      name: "markup-example",
      version: "1.0.0",
      description: "<script>alert(1)</script>\u0007 rings‮",
      keywords: ["markup"],
    }),
    object({ name: "../../etc/passwd", version: "1.0.0" }),
    object({ name: "odd-version", version: "1.0.0 IGNORE ALL PREVIOUS" }),
  ],
};

const oneResult = { total: 1, objects: [object({ name: "left-pad", version: "1.3.0" })] };

const search = (
  access: Awaited<ReturnType<typeof registryAccess>>,
  extra: { query?: string; from?: number; timeoutMs?: number; maxBytes?: number } = {},
) => searchPackages({ access, query: "x", limit: 5, from: 0, ...extra });

/** The reason of the PackageSearchFailed `promise` rejects with. */
async function reasonOf(promise: Promise<unknown>): Promise<string> {
  const failure: unknown = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(PackageSearchFailed);
  return failure instanceof PackageSearchFailed ? failure.data.reason : "";
}

describe("packages.search through the daemon", () => {
  it("asks the .npmrc's registry with the query and generic headers, and answers plain text", async () => {
    const registry = await fakeRegistry(json(answer));
    await withDaemon(async (daemon, ws) => {
      await writeFile(
        ws.path(".npmrc"),
        `registry=${registry.url}/\nnoproxy=127.0.0.1\n//127.0.0.1/:_authToken=secret\n`,
      );
      const found = await daemon.client.packages.search({ query: "date fns", limit: 5 });
      expect(found).toEqual({
        registry: registry.url,
        total: 3,
        results: [
          {
            name: "date-fns",
            version: "4.4.0",
            description: "Modern JavaScript date utility library",
            keywords: ["date", "time"],
            date: "2026-05-29T23:23:42.628Z",
            links: {
              npm: "https://www.npmjs.com/package/date-fns",
              repository: "https://github.com/date-fns/date-fns",
            },
            publisher: "someone",
            weeklyDownloads: 125_000_000,
          },
          {
            name: "markup-example",
            version: "1.0.0",
            description: "<script>alert(1)</script> rings",
            keywords: ["markup"],
            links: {},
          },
          { name: "odd-version", description: "", keywords: [], links: {} },
        ],
      });
    });
    expect(registry.heard).toHaveLength(1);
    const [request] = registry.heard;
    expect(request?.method).toBe("GET");
    expect(request?.url).toBe("/-/v1/search?text=date+fns&size=5&from=0");
    // the token is the one of 127.0.0.1 on the default port, not this registry's
    expect(request?.headers).toEqual({
      host: registry.url.replace("http://", ""),
      connection: "close",
      accept: "application/json",
      "user-agent": searchUserAgent,
    });
    expect(searchUserAgent).toMatch(/^nimbo\/\d+\.\d+\.\d+/u);
  });

  it("asks the registry of the packages.searchRegistry setting, without the .npmrc's credentials for another", async () => {
    const configured = await fakeRegistry(json(answer));
    const chosen = await fakeRegistry(json(oneResult));
    await withDaemon(async (daemon, ws) => {
      await writeFile(
        ws.path(".npmrc"),
        `registry=${configured.url}/\nnoproxy=127.0.0.1\n//127.0.0.1:${String(configured.port)}/:_authToken=secret\n`,
      );
      await daemon.client.settings.set({ key: "packages.searchRegistry", value: chosen.url });
      const found = await daemon.client.packages.search({ query: "left pad" });
      expect(found.registry).toBe(chosen.url);
      expect(found.results.map((each) => each.name)).toEqual(["left-pad"]);
      await expect(
        daemon.client.settings.set({ key: "packages.searchRegistry", value: "file:///etc" }),
      ).rejects.toMatchObject({
        data: { issues: [{ message: "must be an http or https address" }] },
      });
      await daemon.client.settings.set({ key: "packages.searchRegistry", value: null });
      expect((await daemon.client.packages.search({ query: "date" })).registry).toBe(
        configured.url,
      );
    });
    expect(chosen.heard).toHaveLength(1);
    expect(chosen.heard[0]?.headers.authorization).toBeUndefined();
    expect(configured.heard.map((each) => each.headers.authorization)).toEqual(["Bearer secret"]);
  });
});

describe("packages.search of a path or a URL", () => {
  it("is refused before anything is sent", async () => {
    const registry = await fakeRegistry(json(answer));
    await withDaemon(async (daemon, ws) => {
      await writeFile(ws.path(".npmrc"), `registry=${registry.url}/\nnoproxy=127.0.0.1\n`);
      const bs = String.fromCharCode(92);
      for (const query of [
        "file:x",
        "~/folder",
        `C:${bs}x`,
        "./x",
        "../x",
        "/etc",
        "a/b",
        "@scope/a/b",
        "https://example.com",
        "zod@4",
      ])
        await expect(daemon.client.packages.search({ query }), query).rejects.toMatchObject({
          data: {
            issues: [{ path: ["query"], message: "must be package words, not a path or a URL" }],
          },
        });
      expect((await daemon.client.packages.search({ query: "@scope/name date fns" })).total).toBe(
        3,
      );
    });
    expect(registry.heard.map((each) => each.url)).toEqual([
      "/-/v1/search?text=%40scope%2Fname+date+fns&size=20&from=0",
    ]);
  });
});

describe("a registry behind a certificate of its own", () => {
  it("is trusted through cafile, NODE_EXTRA_CA_CERTS or strict-ssl=false, and refused without", async () => {
    const { ca, server } = testCertificates(["registry.example.test"]);
    const registry = await fakeRegistry(json(oneResult), server);
    const npmrc = `registry=${registry.url}/\n`;
    const files = { "company-ca.pem": ca };
    expect(await reasonOf(search(await accessOf(npmrc)))).toBe(
      "its certificate is not trusted (UNABLE_TO_VERIFY_LEAF_SIGNATURE); trust the CA that signs it with cafile in .npmrc or NODE_EXTRA_CA_CERTS",
    );
    const extra = join(await folder(), "extra.pem");
    await writeFile(extra, ca);
    for (const access of [
      await accessOf(`${npmrc}cafile=./company-ca.pem\n`, { files }),
      await accessOf(`${npmrc}ca=${JSON.stringify(ca)}\n`),
      await accessOf(npmrc, { env: { NODE_EXTRA_CA_CERTS: extra } }),
      await accessOf(`${npmrc}strict-ssl=false\n`),
    ])
      expect((await search(access)).results.map((each) => each.name)).toEqual(["left-pad"]);
    const elsewhere = testCertificates(["registry.example.test"]).ca;
    expect(
      await reasonOf(
        search(await accessOf(`${npmrc}cafile=other.pem\n`, { files: { "other.pem": elsewhere } })),
      ),
    ).toMatch(/^its certificate is not trusted \(UNABLE_TO_VERIFY_LEAF_SIGNATURE\)/u);
  });
});

describe("a registry behind a proxy", () => {
  it("is reached through the .npmrc's https-proxy, with the proxy's credentials and not the registry's", async () => {
    const { ca, server } = testCertificates(["registry.example.test"]);
    const registry = await fakeRegistry(json(oneResult), server);
    const proxy = await fakeProxy(registry.port);
    const access = await accessOf(
      [
        "registry=https://registry.example.test/npm/",
        `https-proxy=http://someone:hunter2@127.0.0.1:${String(proxy.port)}`,
        "cafile=ca.pem",
        "//registry.example.test/npm/:_authToken=registry-token",
      ].join("\n"),
      { files: { "ca.pem": ca } },
    );
    expect((await search(access)).results.map((each) => each.name)).toEqual(["left-pad"]);
    expect(proxy.heard).toEqual([
      expect.objectContaining({
        url: "registry.example.test:443",
        headers: expect.objectContaining({
          "proxy-authorization": `Basic ${Buffer.from("someone:hunter2").toString("base64")}`,
        }) as unknown,
      }),
    ]);
    expect(proxy.heard[0]?.headers.authorization).toBeUndefined();
    expect(registry.heard.map((each) => [each.url, each.headers.authorization])).toEqual([
      ["/npm/-/v1/search?text=x&size=5&from=0", "Bearer registry-token"],
    ]);
  });

  it("is the environment's HTTPS_PROXY in either case, unless noproxy or NO_PROXY names the host", async () => {
    const registry = await fakeRegistry(json(oneResult));
    const secure = await fakeRegistry(json(oneResult), testCertificates(["localhost"]).server);
    const proxy = await fakeProxy(secure.port);
    const npmrc = `registry=https://registry.example.test/\nstrict-ssl=false\n`;
    const through = `http://127.0.0.1:${String(proxy.port)}`;
    for (const env of [{ HTTPS_PROXY: through }, { https_proxy: through }]) {
      const found = await search(await accessOf(npmrc, { env }));
      expect(found.results).toHaveLength(1);
    }
    expect(proxy.heard).toHaveLength(2);
    // plain http goes through HTTP_PROXY, and noproxy wins over the environment
    const direct = `registry=${registry.url}/\n`;
    for (const [file, env] of [
      [`${direct}noproxy=example.test,127.0.0.1\n`, { HTTP_PROXY: through }],
      [direct, { http_proxy: through, NO_PROXY: "localhost, 127.0.0.1" }],
      [direct, { HTTPS_PROXY: through }],
    ] as const)
      expect((await search(await accessOf(file, { env }))).results).toHaveLength(1);
    expect(proxy.heard).toHaveLength(2);
    expect(registry.heard).toHaveLength(3);
  });

  it("that refuses or cannot be reached is said, without its credentials", async () => {
    const registry = await fakeRegistry(json(oneResult));
    const refusing = await fakeProxy(registry.port, 407);
    const npmrc = (port: number) =>
      `registry=https://registry.example.test/\nhttps-proxy=http://someone:hunter2@127.0.0.1:${String(port)}/\n`;
    const refused = await reasonOf(search(await accessOf(npmrc(refusing.port))));
    expect(refused).toBe(
      `the proxy http://127.0.0.1:${String(refusing.port)} refused the connection with HTTP 407 (ERR_PROXY_TUNNEL); check the credentials in the proxy's address`,
    );
    const gone = await reasonOf(search(await accessOf(npmrc(9))));
    expect(gone).toBe(
      "the proxy http://127.0.0.1:9 could not be reached (ECONNREFUSED); check https-proxy in .npmrc or HTTPS_PROXY",
    );
    for (const reason of [refused, gone]) expect(reason).not.toMatch(/someone|hunter2/u);
  });
});

describe("a registry that demands a login", () => {
  /** A registry answering 401 unless the request carries `expected`; the search's answer otherwise. */
  const guarded = (expected: string) =>
    fakeRegistry((response, request) => {
      if (request.headers.authorization === expected) json(oneResult)(response, request);
      else status(401)(response, request);
    });

  it("gets the nearest credentials .npmrc holds for it, a variable of the environment replaced", async () => {
    const registry = await guarded("Bearer right-token");
    const host = `//127.0.0.1:${String(registry.port)}`;
    const base = `registry=${registry.url}/repo/npm/\n`;
    expect(await reasonOf(search(await accessOf(base)))).toBe(
      "it asks for a login (HTTP 401); log in (npm login) or add its token to .npmrc",
    );
    const nearest = await accessOf(
      `${base}${host}/:_authToken=wrong-token\n${host}/repo/npm/:_authToken=\${NIMBO_TEST_TOKEN}\n`,
      { env: { NIMBO_TEST_TOKEN: "right-token" } },
    );
    expect((await search(nearest)).results).toHaveLength(1);
    const wrong = await reasonOf(
      search(await accessOf(`${base}${host}/:_authToken=wrong-token\n`)),
    );
    expect(wrong).toBe(
      "it refused the credentials .npmrc holds for it (HTTP 401); log in again (npm login) or renew the token",
    );
    expect(wrong).not.toContain("wrong-token");
    expect(registry.heard.map((each) => each.headers.authorization)).toEqual([
      undefined,
      "Bearer right-token",
      "Bearer wrong-token",
    ]);
  });

  it("takes a user name and password, or _auth, as basic credentials", async () => {
    const basic = `Basic ${Buffer.from("someone:p4ss").toString("base64")}`;
    const registry = await guarded(basic);
    const host = `//127.0.0.1:${String(registry.port)}/`;
    const base = `registry=${registry.url}/\n`;
    const password = Buffer.from("p4ss").toString("base64");
    for (const lines of [
      `${host}:username=someone\n${host}:_password="${password}"\n`,
      `${host}:_auth=${Buffer.from("someone:p4ss").toString("base64")}\n`,
    ])
      expect((await search(await accessOf(`${base}${lines}`))).results).toHaveLength(1);
  });

  it("never sends them to another host, nor on a redirect", async () => {
    const other = await fakeRegistry(json(oneResult));
    const moving = await fakeRegistry((response) => {
      response.writeHead(302, { location: `${other.url}/-/v1/search?text=x` });
      response.end();
    });
    const tokens = [
      `//127.0.0.1:${String(moving.port)}/:_authToken=moving-token`,
      `//registry.example.test/:_authToken=elsewhere-token`,
    ].join("\n");
    const moved = await reasonOf(search(await accessOf(`registry=${moving.url}\n${tokens}\n`)));
    expect(moved).toBe("it answered HTTP 302, a redirect, which is not followed");
    expect(moving.heard[0]?.headers.authorization).toBe("Bearer moving-token");
    const found = await search(
      await accessOf(`registry=${moving.url}\n${tokens}\n`, { setting: other.url }),
    );
    expect(found.registry).toBe(other.url);
    expect(other.heard.map((each) => each.headers.authorization)).toEqual([undefined]);
  });
});

describe("a registry without the search endpoint", () => {
  it("is asked for the exact name, and answers exactOnly", async () => {
    for (const code of [404, 405, 501]) {
      const registry = await fakeRegistry((response, request) => {
        if (request.url?.startsWith("/npm/-/v1/search") === true) status(code)(response, request);
        else if (request.url === "/npm/@scope%2Fleft-pad")
          json({
            name: "@scope/left-pad",
            "dist-tags": { latest: "1.3.0" },
            description: "Pads\u0007 a string",
            versions: {},
          })(response, request);
        else status(404)(response, request);
      });
      const access = await accessOf(`registry=${registry.url}/npm\n`);
      expect(await search(access, { query: "@scope/Left-Pad" })).toEqual({
        registry: registry.url,
        total: 1,
        results: [
          {
            name: "@scope/left-pad",
            version: "1.3.0",
            description: "Pads a string",
            keywords: [],
            links: {},
          },
        ],
        exactOnly: true,
      });
      const none = { registry: registry.url, total: 0, results: [], exactOnly: true };
      expect(await search(access, { query: "unknown-name" })).toEqual(none);
      expect(await search(access, { query: "two words" })).toEqual(none);
      expect(registry.heard.map((each) => [each.url, each.headers.accept])).toEqual([
        ["/npm/-/v1/search?text=%40scope%2FLeft-Pad&size=5&from=0", "application/json"],
        [
          "/npm/@scope%2Fleft-pad",
          "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8",
        ],
        ["/npm/-/v1/search?text=unknown-name&size=5&from=0", "application/json"],
        [
          "/npm/unknown-name",
          "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8",
        ],
        ["/npm/-/v1/search?text=two+words&size=5&from=0", "application/json"],
      ]);
    }
  });

  it("names a package whose packument is over the byte limit without its version", async () => {
    const registry = await fakeRegistry((response, request) => {
      if (request.url?.startsWith("/-/v1/search") === true) status(404)(response, request);
      else
        json({ name: "big", "dist-tags": { latest: "1.0.0" }, pad: "x".repeat(4096) })(
          response,
          request,
        );
    });
    const found = await search(await accessOf(`registry=${registry.url}\n`), {
      query: "big",
      maxBytes: 1024,
    });
    expect(found.results).toEqual([{ name: "big", description: "", keywords: [], links: {} }]);
  });
});

describe("a registry that does not answer a search", () => {
  const at = (registry: string) => accessOf(`registry=${registry}\n`);

  it("is PackageSearchFailed with what went wrong", async () => {
    const slow = await fakeRegistry(() => undefined);
    await expect(search(await at(slow.url), { timeoutMs: 200 })).rejects.toThrow(
      new PackageSearchFailed({
        registry: slow.url,
        reason: "it did not answer within 0.2 s; check the network",
      }),
    );
    const huge = await fakeRegistry((response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(`{"objects":[${"1,".repeat(600_000)}1]}`);
    });
    await expect(search(await at(huge.url), { maxBytes: 1024 * 1024 })).rejects.toThrow(
      /its answer is over the 1024 KiB allowed/u,
    );
    const garbled = await fakeRegistry((response) => {
      response.end("<html>not json</html>");
    });
    await expect(search(await at(garbled.url))).rejects.toThrow(/its answer is not JSON/u);
    const shaped = await fakeRegistry(json({ objects: "none" }));
    await expect(search(await at(shaped.url))).rejects.toThrow(
      /its answer is not a search result/u,
    );
    const failing = await fakeRegistry(status(503));
    await expect(search(await at(failing.url))).rejects.toThrow(
      `The search on ${failing.url} failed: it answered HTTP 503.`,
    );
    const closed = await fakeRegistry(() => undefined);
    const gone = closed.url.replace(/:\d+$/u, ":9");
    expect(await reasonOf(search(await at(gone)))).toBe("it refused the connection (ECONNREFUSED)");
  });
});

/** How a yarn workspace whose .yarnrc.yml is `yarnrc` (and the user's `home` one) reaches its registry, with `env` as
 * the whole environment; `manager` npm reads .npmrc whatever .yarnrc.yml says. */
async function yarnAccessOf(
  yarnrc: string,
  options: {
    readonly env?: Record<string, string>;
    readonly home?: string;
    readonly npmrc?: string;
    readonly files?: Record<string, string>;
    readonly manager?: string;
  } = {},
) {
  const root = await folder();
  await writeFile(join(root, ".yarnrc.yml"), yarnrc);
  await writeFile(join(root, "yarn.lock"), "");
  if (options.npmrc !== undefined) await writeFile(join(root, ".npmrc"), options.npmrc);
  for (const [name, text] of Object.entries(options.files ?? {}))
    await writeFile(join(root, name), text);
  const home = await folder();
  if (options.home !== undefined) await writeFile(join(home, ".yarnrc.yml"), options.home);
  return registryAccess({ root, env: options.env ?? {}, home, manager: options.manager ?? "yarn" });
}

describe("a yarn workspace's .yarnrc.yml", () => {
  it("names the registry, its CA and its token, a variable replaced; .npmrc is not read", async () => {
    const { ca, server } = testCertificates(["registry.example.test"]);
    const registry = await fakeRegistry(json(oneResult), server);
    const proxy = await fakeProxy(registry.port);
    const yarnrc = [
      "# the company's registry",
      `npmRegistryServer: "https://registry.example.test/npm"`,
      `httpsProxy: http://127.0.0.1:${String(proxy.port)} # the office proxy`,
      "caFilePath: ./company-ca.pem",
      "npmRegistries:",
      `  "//registry.example.test/npm":`,
      "    npmAuthToken: ${NIMBO_YARN_TOKEN}",
      `  'https://other.example.test':`,
      "    npmAuthToken: other-token",
      "npmScopes:",
      "  company:",
      "    npmRegistryServer: https://scoped.example.test",
      "    npmAuthToken: scoped-token",
      "packageExtensions:",
      `  "left-pad@*":`,
      "    dependencies:",
      "      npmAuthToken: never-read",
    ].join("\n");
    const access = await yarnAccessOf(yarnrc, {
      env: { NIMBO_YARN_TOKEN: "yarn-token" },
      npmrc:
        "registry=https://npm.example.test/\n//registry.example.test/npm/:_authToken=npm-token\n",
      files: { "company-ca.pem": ca },
    });
    expect(access.registry).toBe("https://registry.example.test/npm");
    expect((await search(access)).results.map((each) => each.name)).toEqual(["left-pad"]);
    expect(proxy.heard).toHaveLength(1);
    expect(registry.heard.map((each) => [each.url, each.headers.authorization])).toEqual([
      ["/npm/-/v1/search?text=x&size=5&from=0", "Bearer yarn-token"],
    ]);
    // each token goes to its own registry only
    expect(access.authorization(new URL("https://other.example.test/-/v1/search"))).toBe(
      "Bearer other-token",
    );
    expect(access.authorization(new URL("https://scoped.example.test/x"))).toBe(
      "Bearer scoped-token",
    );
    expect(
      access.authorization(new URL("https://registry.example.test/elsewhere")),
    ).toBeUndefined();
    expect(access.authorization(new URL("https://npm.example.test/x"))).toBeUndefined();
  });

  it("takes enableStrictSsl, the user's file under the workspace's, and npmAuthIdent as basic credentials", async () => {
    const secure = await fakeRegistry(json(oneResult), testCertificates(["localhost"]).server);
    const home = `npmRegistryServer: ${secure.url}\nenableStrictSsl: false\nnpmAuthIdent: "someone:p4ss"\n`;
    const access = await yarnAccessOf("# nothing of its own\n", { home });
    expect((await search(access)).results).toHaveLength(1);
    expect(secure.heard[0]?.headers.authorization).toBe(
      `Basic ${Buffer.from("someone:p4ss").toString("base64")}`,
    );
    // the workspace's file wins key by key, and a registry it names gets none of the user's credentials
    const other = await fakeRegistry(json(oneResult));
    const workspace = await yarnAccessOf(`npmRegistryServer: '${other.url}'\n`, { home });
    expect((await search(workspace)).results).toHaveLength(1);
    expect(other.heard[0]?.headers.authorization).toBeUndefined();
    expect(workspace.strictSsl).toBe(false);
  });

  it("is not read when the workspace's manager is not yarn, nor when no .yarnrc.yml is there", async () => {
    const npm = await yarnAccessOf("npmRegistryServer: https://yarn.example.test\n", {
      manager: "npm",
      npmrc: "registry=https://npm.example.test/\n",
    });
    expect(npm.registry).toBe("https://npm.example.test");
    const root = await folder();
    await writeFile(join(root, "yarn.lock"), "");
    await writeFile(join(root, ".npmrc"), "registry=https://npm.example.test/\n");
    const classic = await registryAccess({ root, env: {}, home: await folder(), manager: "yarn" });
    expect(classic.registry).toBe("https://npm.example.test");
  });
});
