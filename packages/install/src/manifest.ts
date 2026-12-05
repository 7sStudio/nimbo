// A release's manifest.json and the artefacts it names: fetched from the releases base (an http(s) URL, a file:// URL or
// an absolute folder, so a release can be tried from disk), each tarball checked against the manifest's size and
// SHA-256 before anything is unpacked. An http(s) fetch goes through the proxy the environment names and trusts the
// system's certificates and NODE_EXTRA_CA_CERTS (network.ts), follows a few redirects to https only, and says what to
// set when a proxy or a certificate stops it.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { Agent as HttpAgent, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

import { JsnbError, productName, productVersion } from "@jsnb/core";
import { z } from "zod";

import { InstallFailed } from "./errors.js";
import { connectionFailure, envProxy, trustedIn } from "./network.js";
import { ReleaseRefused } from "./signature.js";
import { isReleaseVersion } from "./versions.js";

const Artefact = z.object({
  file: z
    .string()
    .regex(/^[A-Za-z0-9]+-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?-[a-z]+-[a-z0-9]+\.tar\.gz$/u),
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
});
export type Artefact = z.infer<typeof Artefact>;

export const Manifest = z.object({
  name: z.string(),
  version: z.string().refine(isReleaseVersion, "not a release version such as 0.2.0"),
  commit: z.string().max(64),
  /** When the release was made (its commit's time, ISO 8601). */
  date: z.iso.datetime({ offset: true }).optional(),
  /** The release's notes page. */
  notes: z.url({ protocol: /^https?$/u }).optional(),
  targets: z.record(z.string(), Artefact),
});
export type Manifest = z.infer<typeof Manifest>;

/** A release could not be fetched, read or trusted. */
export class ReleaseUnavailable extends JsnbError {
  declare readonly data: { readonly url: string; readonly reason: string };
  constructor(
    data: { readonly url: string; readonly reason: string },
    options: { cause?: unknown } = {},
  ) {
    super({
      name: "ReleaseUnavailable",
      message: `${data.reason} (${data.url}).`,
      data,
      ...options,
    });
  }
}

/** The folder a release's files are in: the latest release's, or version `version`'s (GitHub's layout). */
export function releaseFolder(base: string, version: string | undefined): string {
  const root = base.replace(/\/+$/u, "");
  return version === undefined ? `${root}/latest/download` : `${root}/download/v${version}`;
}

/** Nothing at `url`: the server answered 404, or the file is not there. */
export class ReleaseMissing extends JsnbError {
  declare readonly data: { readonly url: string };
  constructor(data: { readonly url: string }) {
    super({ name: "ReleaseMissing", message: `Nothing at ${data.url}.`, data });
  }
}

export type FetchOptions = {
  /** Bytes received so far, and the total when the server says it. */
  readonly onProgress?: (received: number, total: number | undefined) => void;
  readonly signal?: AbortSignal;
  /** How long the server may stay silent, 30 s by default. */
  readonly idleMs?: number;
  /** The environment whose proxy and NODE_EXTRA_CA_CERTS apply; the process's by default. */
  readonly env?: Readonly<Record<string, string | undefined>>;
};

/** Why `error` stopped a request to the release server, `proxy` the one it went through: what to set to fix it. */
function unreachableReason(error: unknown, proxy: URL | undefined): string {
  const cause = connectionFailure(error, proxy !== undefined);
  const via = proxy === undefined ? "" : ` through the proxy ${proxy.origin}`;
  switch (cause.kind) {
    case "untrusted":
      return `The release server's certificate is not trusted${via} (${cause.code}): a proxy that inspects TLS signs it with its own authority; trust that authority with NODE_EXTRA_CA_CERTS=<its PEM file> or the system's trust store`;
    case "invalid":
      return `The release server's certificate is not valid${via} (${cause.code})`;
    case "proxyRefused": {
      const said = cause.status === undefined ? "" : ` with HTTP ${String(cause.status)}`;
      const login =
        cause.status === 407
          ? "; put its credentials in HTTPS_PROXY (http://user:password@host:port)"
          : "";
      return `The proxy ${proxy?.origin ?? ""} refused the connection${said} (${cause.code})${login}`;
    }
    case "proxyUnreachable":
      return `The proxy ${proxy?.origin ?? ""} could not be reached (${cause.code}); check HTTPS_PROXY and NO_PROXY`;
    case "unresolved":
      return `The release server's address could not be resolved (${cause.code}); check the network, or set HTTPS_PROXY if it is reached through a proxy`;
    case "refused":
      return `The release server refused the connection${via} (${cause.code})`;
    case "other":
      return `The release server could not be reached${via}${cause.code === undefined ? "" : ` (${cause.code})`}`;
  }
}

/** The body of `response`, chunk by chunk; the request's idle timer guards each wait. */
async function readBody(response: IncomingMessage, options: FetchOptions): Promise<Uint8Array> {
  const header = Number(response.headers["content-length"] ?? "");
  const total = Number.isFinite(header) && header > 0 ? header : undefined;
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of response) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    chunks.push(bytes);
    received += bytes.byteLength;
    options.onProgress?.(received, total);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

const redirects = new Set([301, 302, 303, 307, 308]);

type Exchange = {
  readonly response: IncomingMessage;
  readonly done: () => void;
};

/** One GET of `url` through the proxy the environment names for it, trusting what the environment trusts. */
function get(url: URL, proxy: URL | undefined, options: FetchOptions, timedOut: () => void) {
  const secure = url.protocol === "https:";
  const proxyEnv =
    proxy === undefined ? undefined : { [secure ? "HTTPS_PROXY" : "HTTP_PROXY"]: proxy.href };
  const agent = secure
    ? new HttpsAgent({
        keepAlive: false,
        ca: [...trustedIn(options.env ?? process.env)],
        ...(proxyEnv === undefined ? {} : { proxyEnv }),
      })
    : new HttpAgent({ keepAlive: false, ...(proxyEnv === undefined ? {} : { proxyEnv }) });
  return new Promise<Exchange>((resolve, reject) => {
    const request = (secure ? httpsRequest : httpRequest)(url, {
      method: "GET",
      agent,
      headers: { "user-agent": `${productName}/${productVersion}` },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    request.setTimeout(options.idleMs ?? 30_000, () => {
      timedOut();
      request.destroy(new DOMException("The release server stopped sending", "TimeoutError"));
    });
    request.on("response", (response) => {
      resolve({
        response,
        done: () => {
          agent.destroy();
        },
      });
    });
    request.on("error", (error) => {
      agent.destroy();
      reject(error);
    });
    request.end();
  });
}

async function download(url: string, options: FetchOptions): Promise<Uint8Array> {
  const env = options.env ?? process.env;
  let target = new URL(url);
  for (let hops = 0; ; hops += 1) {
    const proxy = envProxy(target, env);
    let answered = false;
    const quiet = { silent: false };
    try {
      const { response, done } = await get(target, proxy, options, () => {
        quiet.silent = true;
      });
      answered = true;
      try {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if (redirects.has(status) && location !== undefined && hops < 5) {
          response.resume();
          const next = new URL(location, target);
          if (
            next.protocol !== "https:" &&
            !(next.protocol === "http:" && target.protocol === "http:")
          )
            throw new ReleaseUnavailable({
              url,
              reason: `The release server sent it to ${next.protocol} address`,
            });
          target = next;
          continue;
        }
        if (status === 404) {
          response.resume();
          throw new ReleaseMissing({ url });
        }
        if (status < 200 || status > 299) {
          response.resume();
          const reason =
            status === 407
              ? `The proxy ${proxy?.origin ?? ""} asks for credentials (HTTP 407); put them in HTTP_PROXY or HTTPS_PROXY (http://user:password@host:port)`
              : `The release server answered ${String(status)}`;
          throw new ReleaseUnavailable({ url, reason });
        }
        return await readBody(response, options);
      } finally {
        done();
      }
    } catch (error) {
      if (options.signal?.aborted === true) throw error;
      if (error instanceof ReleaseMissing || error instanceof ReleaseUnavailable) throw error;
      const reason = quiet.silent
        ? answered
          ? "The release server stopped sending"
          : "The release server did not answer in time"
        : unreachableReason(error, proxy);
      throw new ReleaseUnavailable({ url, reason }, { cause: error });
    }
  }
}

/** The bytes at `url`: an http(s) download, a file:// URL or an absolute path. */
export async function fetchBytes(url: string, options: FetchOptions = {}): Promise<Uint8Array> {
  if (/^https?:\/\//u.test(url)) return download(url, options);
  const path = url.startsWith("file://") ? fileURLToPath(url) : url;
  if (!isAbsolute(path)) {
    throw new ReleaseUnavailable({
      url,
      reason: "The releases base is not an http(s) URL, a file:// URL or an absolute folder",
    });
  }
  try {
    const bytes = new Uint8Array(await readFile(path));
    options.onProgress?.(bytes.byteLength, bytes.byteLength);
    return bytes;
  } catch (error) {
    if (error instanceof Error && Reflect.get(error, "code") === "ENOENT")
      throw new ReleaseMissing({ url });
    throw new ReleaseUnavailable(
      { url, reason: "The release file could not be read" },
      { cause: error },
    );
  }
}

/** The manifest in `bytes`, or ReleaseUnavailable naming `url`. */
export function parseManifest(bytes: Uint8Array, url: string): Manifest {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    throw new InstallFailed(
      {
        what: `The release's manifest is not JSON (${url}).`,
        todo: "The release looks wrong; report it.",
      },
      { cause: error },
    );
  }
  const parsed = Manifest.safeParse(json);
  if (!parsed.success) {
    throw new InstallFailed({
      what: `The release's manifest does not have the expected shape (${url}).`,
      todo: "The release looks wrong; report it.",
    });
  }
  return parsed.data;
}

export const sha256Of = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** Throws InstallFailed unless `bytes` are exactly the artefact the manifest describes. */
export function verifyArtefact(bytes: Uint8Array, artefact: Artefact, url: string): void {
  const todo =
    "Nothing was installed. Try again; if it fails again, the release is damaged: report it.";
  if (bytes.byteLength !== artefact.size) {
    throw new InstallFailed({
      what:
        bytes.byteLength < artefact.size
          ? `The download of ${artefact.file} is incomplete.`
          : `The download of ${artefact.file} is larger than the release says.`,
      todo,
      details: [
        `expected  ${String(artefact.size)} bytes`,
        `received  ${String(bytes.byteLength)} bytes`,
        `from      ${url}`,
      ],
    });
  }
  const found = sha256Of(bytes);
  if (found !== artefact.sha256) {
    throw new ReleaseRefused("bad-download", {
      what: `The download of ${artefact.file} does not match its checksum.`,
      todo,
      details: [`expected  ${artefact.sha256}`, `received  ${found}`, `from      ${url}`],
    });
  }
}
