// The local ESLint plugin "jsnb": the registry rules, loaded by eslint.config.js.
import { mutationsThroughCommands } from "./mutations-through-commands.js";
import { noClientInComponents } from "./no-client-in-components.js";
import { noFlakyTiming } from "./no-flaky-timing.js";
import { noGlobalthisWrites } from "./no-globalthis-writes.js";

const plugin = {
  meta: { name: "eslint-plugin-jsnb", version: "0.0.0" },
  rules: {
    "no-client-in-components": noClientInComponents,
    "no-flaky-timing": noFlakyTiming,
    "no-globalthis-writes": noGlobalthisWrites,
    "mutations-through-commands": mutationsThroughCommands,
  },
};

export default plugin;
