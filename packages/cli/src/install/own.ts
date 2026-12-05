// This CLI's own install: its package folder is two levels above this module (src/install/ and dist/install/ alike).
import { fileURLToPath } from "node:url";

import type { Installation } from "@jsnb/install";
import { findInstallation } from "@jsnb/install";

/** How this CLI was installed. */
export const findOwnInstallation = (): Promise<Installation> =>
  findInstallation(fileURLToPath(new URL("../..", import.meta.url)));
