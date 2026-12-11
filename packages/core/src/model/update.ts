// What app.about says of the running nimbo.
import { z } from "zod";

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
});
export type About = z.infer<typeof About>;
