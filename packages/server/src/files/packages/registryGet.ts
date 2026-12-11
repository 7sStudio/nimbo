// One GET of the registry with node:http(s): through the proxy the configuration names (Node's own proxy support, the
// agent's `proxyEnv` given that one proxy), trusting the registry access's certificates, with the Authorization header
// .npmrc gives that URL. No redirect is followed, no cookie kept; the answer's body is read only on a 2xx, up to
// `maxBytes`. A failure keeps Node's error and says whether it went through a proxy, for the reason the search gives.
import type { IncomingMessage } from "node:http";
import { Agent as HttpAgent, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";

import { trustedByDefault } from "./network.js";

import type { RegistryAccess } from "./registry.js";

export type RegistryAnswer =
  | {
      readonly kind: "answered";
      readonly status: number;
      /** The body of a 2xx answer; undefined when it is over `maxBytes`. */
      readonly body?: string;
      /** Whether .npmrc's credentials went with the request. */
      readonly authorized: boolean;
    }
  | {
      readonly kind: "failed";
      readonly error: unknown;
      /** The proxy the request went through, its origin only. */
      readonly proxy?: string;
    };

export type RegistryGet = {
  readonly access: RegistryAccess;
  /** Active target registry base URL (defaults to `access.registry`, overridden for scoped `@scope:registry` lookups). */
  readonly registry?: string;
  readonly url: URL;
  readonly accept: string;
  readonly userAgent: string;
  readonly signal: AbortSignal;
  readonly maxBytes: number;
};

/** The body of `response`, undefined once it is over `maxBytes` (the rest is never read). */
async function cappedBody(
  response: IncomingMessage,
  maxBytes: number,
): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.byteLength;
    if (size > maxBytes) {
      response.destroy();
      return undefined;
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** GETs `url`, which must be under the registry: its credentials never go anywhere else. */
export async function registryGet(get: RegistryGet): Promise<RegistryAnswer> {
  const { access, url } = get;
  const targetRegistry = get.registry ?? access.registry;
  const within = url.href.startsWith(`${targetRegistry}/`);
  const authorization = within ? access.authorization(url) : undefined;
  const proxy = access.proxy(url);
  const secure = url.protocol === "https:";
  const proxyEnv =
    proxy === undefined ? undefined : { [secure ? "HTTPS_PROXY" : "HTTP_PROXY"]: proxy.href };
  const agent = secure
    ? new HttpsAgent({
        keepAlive: false,
        ca: [...trustedByDefault(), ...access.ca],
        rejectUnauthorized: access.strictSsl,
        ...(proxyEnv === undefined ? {} : { proxyEnv }),
      })
    : new HttpAgent({ keepAlive: false, ...(proxyEnv === undefined ? {} : { proxyEnv }) });
  const proxied = proxy === undefined ? {} : { proxy: proxy.origin };
  try {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = (secure ? httpsRequest : httpRequest)(url, {
        method: "GET",
        agent,
        headers: {
          accept: get.accept,
          "user-agent": get.userAgent,
          ...(authorization === undefined ? {} : { authorization }),
        },
        signal: get.signal,
      });
      request.on("response", resolve);
      request.on("error", reject);
      request.end();
    });
    const status = response.statusCode ?? 0;
    const authorized = authorization !== undefined;
    if (status < 200 || status > 299) {
      response.destroy();
      return { kind: "answered", status, authorized };
    }
    const body = await cappedBody(response, get.maxBytes);
    return { kind: "answered", status, authorized, ...(body === undefined ? {} : { body }) };
  } catch (error) {
    return { kind: "failed", error, ...proxied };
  } finally {
    agent.destroy();
  }
}
