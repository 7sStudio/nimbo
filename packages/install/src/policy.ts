// The administrator's switch over this machine's updates, which no user setting overrides: a JSON file in the
// system's own place (root-owned, so a user cannot change it), and a variable an image or a managed environment can
// set. The file says `{ "updates": false }` to turn every update off (the daemon's checks and installs, and
// `nimbo upgrade`), and may fix the releases address (`"releases": "<url>"`, an internal mirror), whose releases must
// still be signed by the keys the build trusts. A file that cannot be read or is not that shape turns updates off:
// the administrator meant to restrict them.
import { readFileSync } from "node:fs";

import { JsnbError, productName } from "@jsnb/core";
import { z } from "zod";

type Env = Readonly<Record<string, string | undefined>>;

/** Where the administrator's file is on `platform`. */
export const policyFile = (platform: NodeJS.Platform = process.platform): string =>
  platform === "darwin"
    ? `/Library/Application Support/${productName}/policy.json`
    : `/etc/${productName}/policy.json`;

/** The variable that turns updates off for a process tree when it is `off`. */
export const policyVariable = "NIMBO_UPDATES";

export type UpdatePolicy = {
  /** Updates are turned off, and what turned them off (the file or the variable); undefined when they are allowed. */
  readonly off: { readonly by: string; readonly detail?: string } | undefined;
  /** The releases address the administrator fixed, and the file that fixed it. */
  readonly releases: { readonly url: string; readonly by: string } | undefined;
};

const Policy = z.object({
  updates: z.boolean().optional(),
  releases: z.url({ protocol: /^https?$/u }).optional(),
});

/** The policy `file` and `env` set; `file` is only ever another path in tests. */
export function readPolicy(env: Env, file: string = policyFile()): UpdatePolicy {
  const fromEnv = env[policyVariable] === "off" ? { by: policyVariable } : undefined;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error instanceof Error && Reflect.get(error, "code") === "ENOENT")
      return { off: fromEnv, releases: undefined };
    return { off: { by: file, detail: "it cannot be read" }, releases: undefined };
  }
  let parsed: z.infer<typeof Policy>;
  try {
    const result = Policy.safeParse(JSON.parse(text));
    if (!result.success) throw new Error("not the expected shape");
    parsed = result.data;
  } catch {
    return {
      off: { by: file, detail: 'it is not JSON such as { "updates": false }' },
      releases: undefined,
    };
  }
  return {
    off: parsed.updates === false ? { by: file } : fromEnv,
    releases: parsed.releases === undefined ? undefined : { url: parsed.releases, by: file },
  };
}

/** The words for updates turned off by `off`. */
export const turnedOffText = (off: NonNullable<UpdatePolicy["off"]>): string =>
  `Updates are turned off by your administrator (${off.by}${off.detail === undefined ? "" : `: ${off.detail}`}).`;

/** An update asked for where the administrator turned updates off. */
export class UpdatesTurnedOff extends JsnbError {
  declare readonly data: { readonly by: string; readonly what: string; readonly todo: string };
  constructor(off: NonNullable<UpdatePolicy["off"]>) {
    const what = turnedOffText(off);
    const todo = "Ask your administrator for the new version.";
    super({
      name: "UpdatesTurnedOff",
      message: `${what} ${todo}`,
      data: { by: off.by, what, todo },
    });
  }
}
