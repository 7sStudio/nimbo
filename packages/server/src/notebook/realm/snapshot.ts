// cell.snapshot: the page holding the realm reads the client cell's container, sanitised and cut
// (runtime-web's display/agentSnapshot.ts); the daemon redacts what it answers like every report of the page's. An
// image is the headless page's PNG of that container, taken by the daemon through the browser; a tab draws its own in
// the page (runtime-web's display/containerImage.ts).
import type { CellId, RealmSnapshotAnswer } from "@jsnb/core";
import {
  InvalidParams,
  NotAvailable,
  PageTimeout,
  RealmNotAttached,
  RealmSnapshotAnswer as Answer,
} from "@jsnb/core";

import type { GuardedPage, Shot } from "../../kernel/headless/page.js";
import type { SessionContext } from "../session/context.js";
import type { Attachment, RealmDeps, RealmState } from "./state.js";

/** The text of a cell with no container in the page. */
const notRendered =
  "(nothing rendered: this cell has no container in the page holding the realm; run it there first. A page that was closed, idle or taken over holds none of its earlier runs.)";

/** How long the page has to read its container. */
const pageWaitMs = 5000;

/** cell.snapshot's answer before its API form: the read, and the PNG from the headless page or the tab. */
export type SnapshotAnswer = Omit<RealmSnapshotAnswer, "image" | "imageFailed"> & {
  readonly image?: Shot;
};

export type SnapshotRequest = {
  readonly cell: CellId;
  readonly maxBytes: number;
  readonly html: boolean;
  /** The PNG's cap in bytes, when an image is asked for. */
  readonly image?: number | undefined;
};

/** How long the headless page has to let its container be taken. */
const imageWaitMs = 10_000;

/** An image that does not fit `maxBytes` even at a twentieth of its size. */
const tooLarge = (maxBytes: number): InvalidParams =>
  new InvalidParams({
    issues: [
      {
        path: ["imageMaxBytes"],
        message: `the container's PNG does not fit ${String(maxBytes)} bytes even at a twentieth of its size; raise imageMaxBytes`,
      },
    ],
  });

/** The PNG of `cell`'s container in the headless page, cut to `maxBytes`; undefined when it has no box. */
async function imageOf(
  context: SessionContext,
  page: GuardedPage,
  { cell, maxBytes }: { readonly cell: CellId; readonly maxBytes: number },
): Promise<Shot | undefined> {
  const shot = await page.shoot(cell, { maxBytes, timeoutMs: imageWaitMs });
  if (shot === "timeout")
    throw new PageTimeout({
      notebook: context.ref,
      request: "the container's image",
      timeoutMs: imageWaitMs,
    });
  if (shot !== "tooLarge") return shot;
  throw tooLarge(maxBytes);
}

/** The image a tab drew of the container: the answer's PNG, or why there is none. */
function tabImage(
  context: SessionContext,
  answer: RealmSnapshotAnswer,
  maxBytes: number,
): Shot | undefined {
  if (answer.imageFailed !== undefined)
    throw new NotAvailable({
      feature: "cell.snapshot image",
      reason: `the tab holding ${context.ref}'s client realm could not draw the container: ${answer.imageFailed}`,
    });
  if (answer.image === "tooLarge") throw tooLarge(maxBytes);
  return answer.image;
}

/** The page's own read of the container, redacted; PAGE_TIMEOUT when it does not answer in time. */
async function askPage(
  context: SessionContext,
  deps: RealmDeps,
  attachment: Attachment,
  request: SnapshotRequest,
): Promise<RealmSnapshotAnswer> {
  // a tab draws the image itself, which takes as long as the headless page's screenshot
  const drawing = attachment.kind === "tab" && request.image !== undefined;
  const waitMs = drawing ? imageWaitMs : pageWaitMs;
  const timeout = AbortSignal.timeout(waitMs);
  const signal = AbortSignal.any([timeout, attachment.detached.signal]);
  const params = {
    cell: request.cell,
    maxBytes: request.maxBytes,
    html: request.html,
    ...(drawing ? { image: request.image } : {}),
  };
  let raw: unknown;
  try {
    raw = await attachment.page.request("realm.snapshot", params, signal);
  } catch (error) {
    if (timeout.aborted)
      throw new PageTimeout(
        { notebook: context.ref, request: "realm.snapshot", timeoutMs: waitMs },
        { cause: error },
      );
    if (attachment.detached.signal.aborted)
      throw new RealmNotAttached({ notebook: context.ref }, { cause: error });
    throw error;
  }
  const answer = Answer.parse(raw);
  const redact = deps.secrets.view("file");
  const text = redact(answer.text);
  return answer.html === undefined
    ? { ...answer, text }
    : { ...answer, text, html: redact(answer.html) };
}

export async function snapshotCell(
  context: SessionContext,
  state: RealmState,
  deps: RealmDeps,
  given: { readonly request: SnapshotRequest; readonly headless: GuardedPage | undefined },
): Promise<SnapshotAnswer> {
  const { request } = given;
  const { attachment } = state;
  if (!attachment) throw new RealmNotAttached({ notebook: context.ref });
  const own = attachment.kind === "headless" ? given.headless : undefined;
  if (own !== undefined && context.hooks.pageDebug.paused())
    throw new NotAvailable({
      feature: "cell.snapshot",
      reason: "the client page is paused in the debugger; resume it (debug.resume) first.",
    });
  const { image: drawn, imageFailed, ...asked } = await askPage(context, deps, attachment, request);
  const read = asked.rendered ? asked : { ...asked, text: notRendered };
  if (request.image === undefined || !read.rendered) return read;
  const image =
    own === undefined
      ? tabImage(context, { ...asked, image: drawn, imageFailed }, request.image)
      : await imageOf(context, own, { cell: request.cell, maxBytes: request.image });
  return image === undefined ? read : { ...read, image };
}
