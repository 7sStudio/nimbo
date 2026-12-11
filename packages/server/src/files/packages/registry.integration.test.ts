// The npm configuration packages.search reads, from real .npmrc files in temporary folders: npm's ini (comments,
// quotes, lists, sections, `${NAME}`), the order of the environment, the workspace and the user, the registry and the
// setting that overrides it, the credentials of the `//host/path/:` key nearest to a URL and of no other host, the
// certificates of cafile and ca, and the proxy each URL goes through.
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bypassesProxy } from "./network.js";
import { describe, expect, it, onTestFinished } from "vitest";

import { remedyFor } from "./managerOutput.js";
import { npmConfig, parseNpmrc } from "./npmrc.js";
import { registryAccess } from "./registry.js";
import { searchPackages } from "./search.js";

async function folder(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "nimbo-npmrc-"));
  onTestFinished(() => rm(path, { recursive: true, force: true }));
  return path;
}

/** A workspace and a home with these .npmrc files, and the access read from them with `env`. */
async function world(
  files: { readonly workspace?: string; readonly user?: string },
  env: Record<string, string> = {},
  setting?: string | null,
) {
  const root = await folder();
  const home = await folder();
  if (files.workspace !== undefined) await writeFile(join(root, ".npmrc"), files.workspace);
  if (files.user !== undefined) await writeFile(join(home, ".npmrc"), files.user);
  return {
    root,
    home,
    access: await registryAccess({
      root,
      home,
      env,
      ...(setting === undefined ? {} : { setting }),
    }),
  };
}

describe("an .npmrc", () => {
  it("is read as npm's ini", () => {
    const text = [
      "; a comment",
      "# another",
      "registry = https://registry.example.test/npm/ ; trailing comment",
      'quoted = "a ; b # c"',
      "single = 'x # y'",
      String.raw`escaped = a\;b`,
      "flag",
      "ca[] = first",
      "ca[] = second",
      "token = ${NIMBO_TOKEN}",
      "optional = [${NIMBO_UNSET?}]",
      "kept = ${NIMBO_UNSET}",
      String.raw`literal = \${NIMBO_TOKEN}`,
      "//${NIMBO_HOST}/:_authToken = abc==",
      "[section]",
      "registry = https://ignored.example.test/",
    ].join("\r\n");
    const parsed = parseNpmrc(text, { NIMBO_TOKEN: "t0k", NIMBO_HOST: "registry.example.test" });
    expect(Object.fromEntries(parsed)).toEqual({
      registry: "https://registry.example.test/npm/",
      quoted: "a ; b # c",
      single: "x # y",
      escaped: "a;b",
      flag: "true",
      ca: ["first", "second"],
      token: "t0k",
      optional: "[]",
      kept: "${NIMBO_UNSET}",
      literal: "${NIMBO_TOKEN}",
      "//registry.example.test/:_authToken": "abc==",
    });
  });

  it("is under the environment's npm_config_*, and the workspace's over the user's", async () => {
    const root = await folder();
    const home = await folder();
    await writeFile(join(root, ".npmrc"), "registry=https://workspace.example.test/\nproxy=w\n");
    await writeFile(
      join(home, ".npmrc"),
      "registry=https://user.example.test/\nproxy=u\nnoproxy=n\n",
    );
    const config = await npmConfig({
      root,
      home,
      env: { NPM_CONFIG_HTTPS_PROXY: "e", "npm_config_//registry.example.test/:_authToken": "x" },
    });
    expect(
      ["registry", "proxy", "noproxy", "https-proxy", "//registry.example.test/:_authToken"].map(
        config.get,
      ),
    ).toEqual(["https://workspace.example.test/", "w", "n", "e", "x"]);
    const named = await folder();
    await writeFile(join(named, "npmrc"), "noproxy=named\n");
    const elsewhere = await npmConfig({
      root,
      home,
      env: { npm_config_userconfig: join(named, "npmrc") },
    });
    expect([elsewhere.get("noproxy"), elsewhere.get("proxy")]).toEqual(["named", "w"]);
    expect([config.path("~/ca.pem"), config.path("ca.pem"), config.path("/ca.pem")]).toEqual([
      join(home, "ca.pem"),
      join(root, "ca.pem"),
      "/ca.pem",
    ]);
  });
});

describe("the registry", () => {
  it("is the setting's, else the configuration's, else registry.npmjs.org", async () => {
    const npmrc = { workspace: "registry=https://registry.example.test/npm/\n" };
    expect((await world(npmrc)).access.registry).toBe("https://registry.example.test/npm");
    expect((await world(npmrc, {}, "https://other.example.test/x/")).access.registry).toBe(
      "https://other.example.test/x",
    );
    expect((await world(npmrc, {}, null)).access.registry).toBe(
      "https://registry.example.test/npm",
    );
    expect((await world({ workspace: "registry=file:///x\n" })).access.registry).toBe(
      "https://registry.npmjs.org",
    );
    expect(
      (await world(npmrc, { npm_config_registry: "http://env.example.test:4873/" })).access
        .registry,
    ).toBe("http://env.example.test:4873");
  });
});

describe("the credentials of a URL", () => {
  const url = (text: string) => new URL(text);

  it("are those of the nearest //host/path/ key, the port part of the host", async () => {
    const { access } = await world({
      workspace: [
        "//registry.example.test/:_authToken=host",
        "//registry.example.test/npm/private/:_authToken=private",
        "//registry.example.test/npm/private:_authToken=unslashed",
        "//registry.example.test:8443/:_authToken=port",
      ].join("\n"),
    });
    expect(
      [
        "https://registry.example.test/npm/private/-/v1/search?text=x",
        "https://registry.example.test/npm/private",
        "https://registry.example.test/npm/public/-/v1/search",
        "https://registry.example.test:8443/npm/private/-/v1/search",
        "https://registry.example.test:443/npm/x",
        "https://other.example.test/npm/private/-/v1/search",
        "https://example.test/",
      ].map((each) => access.authorization(url(each))),
    ).toEqual([
      "Bearer private",
      "Bearer unslashed",
      "Bearer host",
      "Bearer port",
      "Bearer host",
      undefined,
      undefined,
    ]);
  });

  it("take a token first, then a user name with its password, then _auth", async () => {
    const key = "//registry.example.test/";
    const password = Buffer.from("p4ss").toString("base64");
    const basic = `Basic ${Buffer.from("someone:p4ss").toString("base64")}`;
    const at = url("https://registry.example.test/-/v1/search");
    const of = async (lines: readonly string[]) =>
      (await world({ user: lines.map((each) => `${key}${each}`).join("\n") })).access.authorization(
        at,
      );
    expect(
      await of([":_auth=raw", `:username=someone`, `:_password=${password}`, ":_authToken=t"]),
    ).toBe("Bearer t");
    expect(await of([":_auth=raw", `:username=someone`, `:_password=${password}`])).toBe(basic);
    expect(await of([":_auth=raw", ":username=someone"])).toBe("Basic raw");
    expect(await of([":username=someone"])).toBeUndefined();
  });

  it("are none for a registry the setting names when .npmrc holds none for it", async () => {
    const { access } = await world(
      {
        workspace:
          "registry=https://registry.example.test/\n//registry.example.test/:_authToken=t\n",
      },
      {},
      "https://registry.npmjs.org",
    );
    expect(access.authorization(url(`${access.registry}/-/v1/search`))).toBeUndefined();
  });
});

describe("the certificates", () => {
  it("are cafile's and ca's, and strict-ssl=false stops checking", async () => {
    const pem = (body: string) => `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`;
    const root = await folder();
    await writeFile(join(root, "bundle.pem"), `${pem("AAAA")}\nnoise\n${pem("BBBB")}\n`);
    const access = await registryAccess({
      root,
      home: await folder(),
      env: {},
    });
    expect(access.ca).toEqual([]);
    expect(access.strictSsl).toBe(true);
    await writeFile(
      join(root, ".npmrc"),
      `cafile=bundle.pem\nca[]=${JSON.stringify(pem("CCCC"))}\nca[]=not a certificate\nstrict-ssl=false\n`,
    );
    const read = await registryAccess({ root, home: await folder(), env: {} });
    expect(read.ca).toEqual([pem("AAAA"), pem("BBBB"), pem("CCCC")]);
    expect(read.strictSsl).toBe(false);
  });
});

describe("the proxy of a URL", () => {
  const https = new URL("https://registry.example.test/npm/-/v1/search");
  const http = new URL("http://registry.example.test:4873/-/v1/search");
  const proxies = async (workspace: string, env: Record<string, string> = {}) => {
    const { access } = await world({ workspace }, env);
    return [access.proxy(https)?.href, access.proxy(http)?.href];
  };

  it("is https-proxy, else proxy, else the environment's, for https; proxy, else HTTP_PROXY, for http", async () => {
    expect(
      await proxies("https-proxy=http://s.example.test:1\nproxy=http://p.example.test:2\n"),
    ).toEqual(["http://s.example.test:1/", "http://p.example.test:2/"]);
    expect(await proxies("proxy=p.example.test:2\n")).toEqual([
      "http://p.example.test:2/",
      "http://p.example.test:2/",
    ]);
    expect(
      await proxies("", {
        https_proxy: "http://s.example.test:1",
        HTTP_PROXY: "http://h.example.test:3",
      }),
    ).toEqual(["http://s.example.test:1/", "http://h.example.test:3/"]);
    expect(await proxies("", { http_proxy: "http://h.example.test:3" })).toEqual([
      "http://h.example.test:3/",
      "http://h.example.test:3/",
    ]);
    expect(await proxies("https-proxy=\nproxy=false\n")).toEqual([undefined, undefined]);
    expect(
      await proxies("https-proxy=http://s.example.test:1\nnoproxy=example.test\n", {
        NO_PROXY: "*",
      }),
    ).toEqual([undefined, undefined]);
  });

  it("is skipped for a host noproxy names", () => {
    const cases: readonly (readonly [string, string, boolean])[] = [
      ["https://registry.example.test/", "*", true],
      ["https://registry.example.test/", "example.test", true],
      ["https://registry.example.test/", ".example.test", true],
      ["https://registry.example.test/", "*.example.test", true],
      ["https://registry.example.test/", "other.test, registry.example.test", true],
      ["https://registry.example.test/", "registry.example.test:443", true],
      ["https://registry.example.test/", "registry.example.test:8443", false],
      ["https://registry.example.test/", "xample.test", false],
      ["https://registry.example.test/", "", false],
      ["http://127.0.0.1:4873/", "127.0.0.1", true],
      ["http://[::1]:4873/", "[::1]", true],
    ];
    for (const [url, list, bypassed] of cases)
      expect(bypassesProxy(new URL(url), list), `${url} ${list}`).toBe(bypassed);
  });
});

describe("corporate Artifactory scoped registry, searchless fallback & remedies", () => {
  it("routes scoped @corp queries to @corp:registry with path-scoped Artifactory token and falls back on 501", async () => {
    const seen: { url: string; auth: string | undefined }[] = [];
    const server = createServer((req, res) => {
      seen.push({ url: req.url ?? "", auth: req.headers.authorization });
      if (req.url?.includes("/-/v1/search")) {
        res.statusCode = 501;
        res.end();
        return;
      }
      if (req.url === "/artifactory/api/npm/corp-npm/@corp%2Fwidgets") {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            name: "@corp/widgets",
            description: "Internal widgets",
            "dist-tags": { latest: "2.1.0" },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    onTestFinished(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    );
    const addr = server.address();
    const port = addr !== null && typeof addr === "object" ? addr.port : 0;
    const basePath = `//127.0.0.1:${String(port)}/artifactory/api/npm/corp-npm/`;
    const npmrc = [
      "registry=https://registry.npmjs.org/",
      `@corp:registry=http:${basePath}`,
      `${basePath}:_authToken=\${CORP_NPM_TOKEN}`,
    ].join("\n");

    const { access } = await world({ workspace: npmrc }, { CORP_NPM_TOKEN: "art-secret-tok" });
    expect(access.registry).toBe("https://registry.npmjs.org");
    expect(access.scopeRegistry?.("@corp")).toBe(
      `http://127.0.0.1:${String(port)}/artifactory/api/npm/corp-npm`,
    );

    const answer = await searchPackages({
      access,
      query: "@corp/widgets",
      limit: 5,
      from: 0,
    });
    expect(answer.exactOnly).toBe(true);
    expect(answer.results).toHaveLength(1);
    expect(answer.results[0]).toMatchObject({
      name: "@corp/widgets",
      version: "2.1.0",
      description: "Internal widgets",
    });
    expect(seen).toEqual([
      {
        url: "/artifactory/api/npm/corp-npm/-/v1/search?text=%40corp%2Fwidgets&size=5&from=0",
        auth: "Bearer art-secret-tok",
      },
      {
        url: "/artifactory/api/npm/corp-npm/@corp%2Fwidgets",
        auth: "Bearer art-secret-tok",
      },
    ]);
  });

  it("provides actionable remedies for corporate TLS, proxy 407, and registry 401/403 failures", () => {
    expect(remedyFor("Error: UNABLE_TO_VERIFY_LEAF_SIGNATURE")).toMatch(
      /cafile|NODE_EXTRA_CA_CERTS/u,
    );
    expect(remedyFor("ERR_PNPM_FETCH_407 Proxy Authentication Required")).toMatch(/proxy/iu);
    expect(remedyFor("npm error code E401 Unable to authenticate")).toMatch(/\.npmrc/u);
  });
});
