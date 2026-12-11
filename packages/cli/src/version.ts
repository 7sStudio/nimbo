// `--version`: the product's version, commit (if stamped), and the API version it speaks.
import { apiVersion, productCommit, productName, productVersion } from "@jsnb/core";

/** `nimbo 0.3.2 (abc1234, API 1)`. */
export function versionText(): Promise<string> {
  const parts = [productCommit, `API ${String(apiVersion)}`].filter((part) => part !== "");
  return Promise.resolve(`${productName} ${productVersion} (${parts.join(", ")})\n`);
}
