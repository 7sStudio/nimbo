// Caps text at a number of UTF-16 units with a trailing … (the repr and preview caps), never
// splitting a surrogate pair, nor a secret when `safeEnd` says where one lies.

/** `text` itself when it fits `max`, else its first `max - 1` units (fewer, to keep clear of a secret) and `…`, so
 * the result is at most `max` long. */
export function cut(
  text: string,
  max: number,
  safeEnd: (text: string, end: number) => number = (_text, end) => end,
): string {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, safeEnd(text, end))}…`;
}
