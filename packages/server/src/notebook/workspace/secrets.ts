// The workspace secrets: names from `.env` (never values, never process.env),
// one key set at a time, and the client's public env that goes with every realm.execute.
import { compilePatterns, isLiveKey, keyPrefixPattern, publicNameMatcher } from "@jsnb/core";
import type { SecretsPolicy } from "@jsnb/core";
import { parseDotenv } from "@jsnb/kernel-node";

import { envNames, readEnvText, setEnvValue } from "../../files/secrets/dotenv.js";

export type SecretsService = {
  readonly list: () => Promise<readonly string[]>;
  readonly set: (name: string, value: string) => Promise<void>;
  /** The public names (secrets.publicNames) with their values, re-read per call: never one holding a key prefix
   * (while secrets.matchKeyPrefixes is on) or an extra pattern's match, nor a live key held back. */
  readonly publicEnv: () => Promise<Readonly<Record<string, string>>>;
};

/** Whether `value` may reach the page under `policy`'s rules. */
function passes(value: string, policy: SecretsPolicy): boolean {
  const { rules } = policy;
  if (!rules.allowLiveKeys && isLiveKey(value)) return false;
  if (rules.matchKeyPrefixes && new RegExp(keyPrefixPattern, "u").test(value)) return false;
  return compilePatterns(rules.patterns).every((pattern) => {
    pattern.lastIndex = 0;
    return !pattern.test(value);
  });
}

/** The secrets of the `.env` at `path` under the settings `rules` holds; `onWrite` hears every write. */
export function createSecrets(
  path: string,
  rules: { readonly policy: () => SecretsPolicy },
  onWrite: () => void,
): SecretsService {
  return {
    list: () => envNames(path),
    set: async (name, value) => {
      await setEnvValue(path, name, value);
      onWrite();
    },
    publicEnv: async () => {
      const values = parseDotenv(await readEnvText(path));
      const policy = rules.policy();
      const isPublic = publicNameMatcher(policy.rules.publicNames);
      return Object.fromEntries(
        Object.entries(values).filter(([name, value]) => isPublic(name) && passes(value, policy)),
      );
    },
  };
}
