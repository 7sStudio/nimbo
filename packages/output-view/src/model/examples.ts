// The query bar's cheat sheet (`?` opens ten examples for the mode), written against Stripe-like events.
import type { QueryMode } from "@jsnb/core";

/** One example: the query and what it does, in a few words. */
export type Example = { readonly query: string; readonly says: string };

/** Ten examples per mode, the simplest first. */
export const examples: Readonly<Record<QueryMode, readonly Example[]>> = {
  filter: [
    { query: "status = succeeded", says: "children whose status is succeeded" },
    { query: "amount > 1000", says: "a number above 1000" },
    { query: "amount >= 1000, currency = usd", says: "both conditions" },
    { query: "metadata.plan exists", says: "the key is there" },
    { query: "email contains @example.com", says: "text inside" },
    { query: "id startsWith evt_", says: "text at the start" },
    { query: "type matches ^charge\\.", says: "a regular expression" },
    { query: "livemode = false", says: "a boolean" },
    { query: 'note = "a, b"', says: "quote a value with a comma" },
    { query: "['first name'] = Ada", says: "a key with a space" },
  ],
  jsonpath: [
    { query: "$.data[*].id", says: "every id" },
    { query: "$..email", says: "every email, at any depth" },
    { query: "$.data[0:10]", says: "the first ten items" },
    { query: "$.data[-1]", says: "the last item" },
    { query: '$.data[?@.status == "succeeded"]', says: "items with that status" },
    { query: '$.data[?@.amount > 1000 && @.currency == "usd"]', says: "two conditions" },
    { query: "$.data[?@.metadata.plan]", says: "items that have the key" },
    { query: '$.data[?search(@.id, "^ch_")]', says: "a pattern inside" },
    { query: '$.data[?match(@.type, "charge\\\\..*")]', says: "a whole-text pattern" },
    { query: "$.data[?length(@.lines.data) > 1]", says: "more than one line" },
  ],
};
