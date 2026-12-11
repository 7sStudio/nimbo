// GET /npm/<spec>: the page's imports, with the bearer header or the page cookie; a
// module as JavaScript, a package's file that is no module as it is (revalidated by its ETag, never framed or run as a
// page of its own, never loaded by another origin), the JSON-RPC error body (with its 4xx/5xx) that names the spec,
// which the page shows as the import's failure, or the bare 404 of a path the path rule refuses.
import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";

import { toWireError } from "../commands/wireError.js";
import type { Log } from "../events/log.js";
import type { PageCookie } from "./auth.js";
import { hasPageCredentials } from "./auth.js";
import { isRead, sendBareUnauthorized, sendError, sendReadOnly, sendStatus } from "./respond.js";

export const npmPrefix = "/npm/";

/** A file sent as it is: its open handle (closed here once sent), its type, size and identity tag. */
type Asset = {
  readonly handle: FileHandle;
  readonly type: string;
  readonly size: number;
  readonly etag: string;
};

type NpmModule =
  | { readonly ok: true; readonly body: string }
  | { readonly ok: true; readonly asset: Asset }
  | { readonly ok: false; readonly status: number; readonly error?: Error };

/**
 * The module a path below /npm/ names (still URL-encoded); `signal` aborts once the client went away; `latest` when
 * the query asks for a workspace module's latest version.
 */
export type NpmModules = (
  rest: string,
  signal: AbortSignal,
  options?: { readonly latest?: boolean },
) => Promise<NpmModule>;

export type NpmRequest = {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly url: URL;
  readonly token: string;
  readonly cookie: PageCookie;
  readonly npm: NpmModules;
  readonly log: Log;
};

/** Answers a request below /npm/. */
export async function answerNpm({
  request,
  response,
  url,
  token,
  cookie,
  npm,
  log,
}: NpmRequest): Promise<void> {
  if (!isRead(request)) {
    sendReadOnly(response);
    return;
  }
  if (!hasPageCredentials(request, token, cookie)) {
    sendBareUnauthorized(response);
    return;
  }
  const gone = new AbortController();
  response.once("close", () => {
    if (!response.writableFinished) gone.abort(new Error("the client went away"));
  });
  const latest = url.searchParams.has("latest");
  const found = await npm(url.pathname.slice(npmPrefix.length), gone.signal, { latest });
  if (!found.ok) {
    if (found.error === undefined) sendStatus(response, found.status);
    else sendError(response, found.status, toWireError(found.error, `GET ${url.pathname}`, log));
    return;
  }
  if ("asset" in found) {
    await sendAsset(request, response, found.asset);
    return;
  }
  const body = Buffer.from(found.body);
  const version = createHash("sha256").update(body).digest("hex").slice(0, 16);
  response.writeHead(200, {
    "content-type": "text/javascript; charset=utf-8",
    "content-length": body.length,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-nimbo-version": version,
  });
  response.end(request.method === "HEAD" ? undefined : body);
}

/** A package's file: 304 when the page holds this very file already, else its bytes streamed. */
async function sendAsset(
  request: IncomingMessage,
  response: ServerResponse,
  asset: Asset,
): Promise<void> {
  const headers = {
    etag: asset.etag,
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  };
  const fresh = request.headers["if-none-match"]
    ?.split(",")
    .some((tag) => tag.trim() === asset.etag);
  if (fresh === true || request.method === "HEAD") {
    await asset.handle.close();
    response.writeHead(fresh === true ? 304 : 200, {
      ...headers,
      ...(fresh === true ? {} : { "content-type": asset.type, "content-length": asset.size }),
    });
    response.end();
    return;
  }
  response.writeHead(200, { ...headers, "content-type": asset.type, "content-length": asset.size });
  // a page that went away mid-file ends the stream, which closes the file
  await pipeline(
    asset.handle.createReadStream({ end: Math.max(asset.size - 1, 0) }),
    response,
  ).catch(() => undefined);
}
