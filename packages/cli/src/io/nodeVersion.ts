// Node.js security version check for CVE-2026-143945 (V8 JSON.parse use-after-free in 26.0.0–26.15.0, fixed in 26.15.1).

/** True when `version` is in the Node 26.0.0–26.15.0 range affected by CVE-2026-143945. */
export function isVulnerableNode26(version: string): boolean {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/u.exec(version.trim());
  if (match === null) return false;
  const major = Number.parseInt(match[1] ?? "0", 10);
  const minor = Number.parseInt(match[2] ?? "0", 10);
  const patch = Number.parseInt(match[3] ?? "0", 10);
  return major === 26 && (minor < 15 || (minor === 15 && patch < 1));
}
