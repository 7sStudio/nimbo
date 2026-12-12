// What app.about and app.updateCheck say of the running nimbo.
import { z } from "zod";

export const InstallMethod = z.enum(["homebrew", "pnpm", "yarn", "bun", "npm", "source"]);
export type InstallMethod = z.infer<typeof InstallMethod>;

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
  /** How this nimbo binary was installed, when known. */
  installMethod: InstallMethod.optional(),
});
export type About = z.infer<typeof About>;

export const UpdateCheckStatus = z.enum(["upToDate", "available", "disabled", "error"]);
export type UpdateCheckStatus = z.infer<typeof UpdateCheckStatus>;

export const UpdateCheck = z.object({
  current: z.string(),
  latest: z.string().nullable(),
  status: UpdateCheckStatus,
  releaseUrl: z.string().nullable(),
  installMethod: InstallMethod,
  upgradeCommand: z.string(),
  checkedAt: z.string().nullable(),
  error: z.string().optional(),
});
export type UpdateCheck = z.infer<typeof UpdateCheck>;
