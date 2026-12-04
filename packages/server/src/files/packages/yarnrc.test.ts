// The .yarnrc.yml reader: the top-level scalars and the npmRegistries and npmScopes maps, quoted or plain, comments
// dropped, variables replaced; everything else of YAML passed over without an error.
import { describe, expect, it } from "vitest";

import { envReplace, parseYarnrc, registryKey } from "./yarnrc.js";

describe("parseYarnrc", () => {
  it("reads scalars plain, single- and double-quoted, with comments after them", () => {
    const file = parseYarnrc(
      [
        "# a comment",
        "npmRegistryServer: https://registry.example.test/npm # the company's",
        `httpsProxy: "http://proxy.example.test:8080"`,
        "caFilePath: 'it''s.pem'",
        "enableStrictSsl: false",
        "nodeLinker: node-modules",
        "",
      ].join("\r\n"),
      {},
    );
    expect(Object.fromEntries(file.values)).toEqual({
      npmRegistryServer: "https://registry.example.test/npm",
      httpsProxy: "http://proxy.example.test:8080",
      caFilePath: "it's.pem",
      enableStrictSsl: "false",
      nodeLinker: "node-modules",
    });
  });

  it("reads npmRegistries and npmScopes, and passes over lists, flow collections, anchors and other maps", () => {
    const file = parseYarnrc(
      [
        "npmRegistries:",
        '  "//registry.example.test/npm":',
        "    npmAuthToken: t1 # its token",
        "    npmAlwaysAuth: true",
        "  https://other.example.test:",
        "    npmAuthIdent: someone:p4ss",
        "npmScopes:",
        "    company:",
        "        npmRegistryServer: https://scoped.example.test",
        "plugins:",
        "  - path: .yarn/plugins/x.cjs",
        "    spec: x",
        "packageExtensions: { a: 1 }",
        "anchored: &a value",
        "\tnpmAuthToken: tabbed",
        "npmAuthToken: top",
      ].join("\n"),
      {},
    );
    const entries = (map: ReadonlyMap<string, ReadonlyMap<string, string>>) =>
      Object.fromEntries([...map].map(([key, value]) => [key, Object.fromEntries(value)]));
    expect(entries(file.registries)).toEqual({
      "//registry.example.test/npm": { npmAuthToken: "t1", npmAlwaysAuth: "true" },
      "https://other.example.test": { npmAuthIdent: "someone:p4ss" },
    });
    expect(entries(file.scopes)).toEqual({
      company: { npmRegistryServer: "https://scoped.example.test" },
    });
    expect(Object.fromEntries(file.values)).toEqual({ npmAuthToken: "top" });
  });

  it("replaces ${NAME}, ${NAME:-default} and ${NAME-default} from the environment", () => {
    const env = { SET: "set", EMPTY: "" };
    expect(envReplace("${SET}|${UNSET}|${EMPTY:-d}|${EMPTY-d}|${UNSET-d}|$SET", env)).toBe(
      "set||d||d|$SET",
    );
    expect(Object.fromEntries(parseYarnrc("npmAuthToken: ${SET}-x\n", env).values)).toEqual({
      npmAuthToken: "set-x",
    });
  });
});

describe("registryKey", () => {
  it("matches an address with or without its protocol and trailing slash, and nothing but http or https", () => {
    expect(registryKey("https://registry.example.test/npm/")).toBe("//registry.example.test/npm");
    expect(registryKey("//registry.example.test:8443/npm")).toBe(
      "//registry.example.test:8443/npm",
    );
    expect(registryKey("file:///etc")).toBeUndefined();
    expect(registryKey("not a url")).toBeUndefined();
  });
});
