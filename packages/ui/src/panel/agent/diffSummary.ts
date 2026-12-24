// The size of an edit as the chat's cell chips show it: "+3", "-1", "+3/-1", or "" when no line changed.
const MAX_LCS_LINES = 250;

export function diffLineSummary(previousSource: string, currentSource: string): string {
  const prev = previousSource === "" ? [] : previousSource.split("\n");
  const curr = currentSource === "" ? [] : currentSource.split("\n");

  let common = 0;
  if (prev.length <= MAX_LCS_LINES && curr.length <= MAX_LCS_LINES) {
    let row = new Uint16Array(curr.length + 1);
    for (let i = 1; i <= prev.length; i += 1) {
      const next = new Uint16Array(curr.length + 1);
      const prevLine = prev[i - 1];
      for (let j = 1; j <= curr.length; j += 1) {
        if (prevLine === curr[j - 1]) {
          next[j] = (row[j - 1] ?? 0) + 1;
        } else {
          const up = row[j] ?? 0;
          const left = next[j - 1] ?? 0;
          next[j] = up > left ? up : left;
        }
      }
      row = next;
    }
    common = row[curr.length] ?? 0;
  } else {
    const counts = new Map<string, number>();
    for (const line of prev) counts.set(line, (counts.get(line) ?? 0) + 1);
    for (const line of curr) {
      const count = counts.get(line) ?? 0;
      if (count > 0) {
        common += 1;
        counts.set(line, count - 1);
      }
    }
  }

  const added = curr.length - common;
  const removed = prev.length - common;
  if (added === 0 && removed === 0) return "";
  if (removed === 0) return `+${String(added)}`;
  if (added === 0) return `-${String(removed)}`;
  return `+${String(added)}/-${String(removed)}`;
}
