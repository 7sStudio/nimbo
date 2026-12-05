// Every string of a JSON value through a redaction, for what leaves the daemon whole. A cell's own code (the `source`
// of a cell object: an id, a cell type, a source and a meta) is left as it is, so an edit an agent makes on what it read
// never writes a mask into a cell; a cell's code is no output. Under a key that carries a cell's values (an output, a
// result, a binding's json) nothing is taken for a cell, so a value shaped like one is redacted whole.
const dataKeys = new Set([
  "json",
  "full",
  "repr",
  "preview",
  "value",
  "values",
  "result",
  "data",
  "outputs",
  "bindings",
  "text",
  "html",
]);
const cellTypes = new Set(["server", "client", "markdown"]);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCell = (value: Readonly<Record<string, unknown>>): boolean =>
  typeof value.id === "string" &&
  typeof value.source === "string" &&
  typeof value.type === "string" &&
  cellTypes.has(value.type) &&
  typeof value.meta === "object" &&
  value.meta !== null;

function walk(value: unknown, redact: (text: string) => string, inData: boolean): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((item: unknown) => walk(item, redact, inData));
  if (!isRecord(value)) return value;
  const record = value;
  const cell = !inData && isCell(record);
  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => [
      redact(key),
      cell && key === "source" ? item : walk(item, redact, inData || dataKeys.has(key)),
    ]),
  );
}

/** `value` with every string and key through `redact`, a cell's code as it is. */
export const redactDeep = (value: unknown, redact: (text: string) => string): unknown =>
  walk(value, redact, false);
