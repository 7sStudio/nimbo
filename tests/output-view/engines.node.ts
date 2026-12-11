// The host's engines in Node.
import type { HostEngines } from "./engines.js";
import { createHostEngines } from "./engines.js";

export function createNodeEngines(): HostEngines {
  return createHostEngines();
}
