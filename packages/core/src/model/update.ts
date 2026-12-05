// The app's own updates as the daemon reports them (update.status, the update.state event) and what app.about says
// of the running nimbo.
import { z } from "zod";

/** How this nimbo was installed: by the installer, Homebrew, a tarball unpacked by hand, or a checkout run from source. */
export const InstallKind = z.enum(["installer", "homebrew", "tarball", "source"]);
export type InstallKind = z.infer<typeof InstallKind>;

/** What update.mode lets the daemon do: never check, check and say so, or also download and install. */
export const UpdateMode = z.enum(["off", "notify", "auto"]);
export type UpdateMode = z.infer<typeof UpdateMode>;

/** A release offered by the releases' manifest. */
const Offered = {
  version: z.string(),
  /** When it was made (ISO 8601), when the manifest says. */
  date: z.string().optional(),
  /** Its release notes page, when the manifest names one. */
  notes: z.string().optional(),
  /** The id of the key that signed its manifest; null when this build trusts no key and verified nothing. */
  signedBy: z.string().nullable().optional(),
};

/** The release signing keys this build trusts, by id; none means it verifies no release's signature. */
export const Signing = z
  .object({
    keys: z.array(z.string()).readonly(),
    /** What that means, in words: the keys a release must be signed by, or that nothing is verified. */
    summary: z.string(),
  })
  .readonly();
export type Signing = z.infer<typeof Signing>;

/** Where an update stands, as VS Code's: one state at a time, the same in every tab. */
export const UpdateState = z.discriminatedUnion("state", [
  /** Nothing under way: no newer release known (or never checked). */
  z.object({ state: z.literal("idle") }).readonly(),
  z.object({ state: z.literal("checking") }).readonly(),
  z.object({ state: z.literal("available"), ...Offered }).readonly(),
  z
    .object({
      state: z.literal("downloading"),
      ...Offered,
      /** Bytes received so far, of `total`. */
      received: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
    })
    .readonly(),
  z.object({ state: z.literal("installing"), ...Offered }).readonly(),
  /** Installed beside the running version, waiting for a restart. */
  z.object({ state: z.literal("ready"), ...Offered }).readonly(),
  /** The daemon is stopping to start again on `version`. */
  z.object({ state: z.literal("restarting"), ...Offered }).readonly(),
  /**
   * The last check, download, install or restart failed: `reason` says why, `retry` what trying again does.
   * `refused`: the release was refused before anything of it was used (its signature did not verify, or it is older
   * than the installed version), which a network failure never is: the release host may be compromised.
   */
  z
    .object({
      state: z.literal("failed"),
      reason: z.string(),
      retry: z.enum(["check", "install", "restart"]),
      version: z.string().optional(),
      refused: z.boolean().optional(),
    })
    .readonly(),
  /** The administrator turned updates off for this machine; no setting turns them on again. `by` is the file or the
   * variable that did. */
  z.object({ state: z.literal("disabled"), reason: z.string(), by: z.string() }).readonly(),
  /** This nimbo is not updated in place: a checkout, Homebrew's, a tarball. `command` is what updates it. */
  z
    .object({
      state: z.literal("notApplicable"),
      install: InstallKind,
      reason: z.string(),
      command: z.string(),
    })
    .readonly(),
]);
export type UpdateState = z.infer<typeof UpdateState>;

/** A workspace whose daemon runs another version than the one installed now. */
const Behind = z.object({ root: z.string(), version: z.string() }).readonly();

export const UpdateStatus = z.object({
  /** The version this daemon runs. */
  current: z.string(),
  mode: UpdateMode,
  update: UpdateState,
  /** When the releases were last read (ISO 8601), null before the first check. */
  checkedAt: z.string().nullable(),
  /** Once a newer version is installed: the other workspaces' daemons still on an older one, until they restart. */
  behind: z.array(Behind).readonly(),
  /** This daemon was started by an update, from that version. */
  updatedFrom: z.string().optional(),
  signing: Signing,
});
export type UpdateStatus = z.infer<typeof UpdateStatus>;

/** A notice file the release ships, served to the page at `path`. */
const Notice = z.object({ name: z.string(), path: z.string() }).readonly();

export const About = z.object({
  product: z.string(),
  version: z.string(),
  /** The release's commit, "" for a checkout. */
  commit: z.string(),
  /** The release's date (ISO 8601), "" for a checkout. */
  date: z.string(),
  apiVersion: z.number().int(),
  /** The Node version the daemon runs on, and the one the kernels start on. */
  node: z.object({ daemon: z.string(), kernels: z.string() }).readonly(),
  /** `<os>-<arch>`, and the system's release. */
  platform: z.string(),
  os: z.string(),
  install: z
    .object({
      kind: InstallKind,
      /** The version's folder (a checkout's root for a source run). */
      location: z.string(),
    })
    .readonly(),
  /** The licence and the third-party notices the release ships. */
  notices: z.array(Notice).readonly(),
  signing: Signing,
});
export type About = z.infer<typeof About>;
