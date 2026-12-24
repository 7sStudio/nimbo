// Generates verified, non-empty GitHub Release notes for a tag (`vX.Y.Z`).
// Prefers the handcrafted `## [X.Y.Z]` section in CHANGELOG.md and falls back to categorized
// Conventional Commits since the previous `v*` tag so no release can ever publish empty notes.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "..");
const repoSlug = "7sStudio/nimbo";

const tag = process.argv[2]?.trim();
if (!tag || !/^v\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(tag)) {
  console.error("Usage: node tools/release-notes.mjs <vX.Y.Z>");
  process.exit(2);
}
const version = tag.slice(1);

function git(args) {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function previousTagFor(currentTag) {
  const tags = git(["tag", "--list", "v*", "--sort=-v:refname"])
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const index = tags.indexOf(currentTag);
  if (index >= 0) return tags[index + 1] ?? null;
  // When generating notes before the tag exists, compare against the latest existing v* tag.
  return tags[0] ?? null;
}

function extractChangelogSection(ver) {
  const changelogPath = resolve(repoRoot, "CHANGELOG.md");
  if (!existsSync(changelogPath)) return null;
  const content = readFileSync(changelogPath, "utf8");
  const headerRe = new RegExp(`^## \\[(?:v)?${escapeRegExp(ver)}\\][^\\n]*$`, "mu");
  const match = headerRe.exec(content);
  if (match === null) return null;
  const start = match.index + match[0].length;
  const rest = content.slice(start);
  const nextMatch = /^## \[/mu.exec(rest);
  const section = (nextMatch === null ? rest : rest.slice(0, nextMatch.index)).trim();
  return section === "" ? null : section;
}

function buildFromCommits(currentTag, prevTag) {
  const refExists = (ref) => {
    try {
      git(["rev-parse", "--verify", "--quiet", ref]);
      return true;
    } catch {
      return false;
    }
  };
  const endRef = refExists(currentTag) ? currentTag : "HEAD";
  const range = prevTag ? `${prevTag}..${endRef}` : endRef;
  const raw = git(["log", "--no-merges", "--format=%h%x09%s", range]);
  const groups = {
    New: [],
    Performance: [],
    Fixed: [],
    Changed: [],
  };
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const [hash, subject = ""] = line.split("\t");
    if (/^chore(?:\([^)]+\))?:\s*(?:release|bump|version)\b/iu.test(subject)) continue;
    const parsed = /^([a-z]+)(?:\(([^)]+)\))?!?:\s*(.+)$/u.exec(subject);
    if (parsed !== null) {
      const type = parsed[1] ?? "";
      const scope = parsed[2] ? `**${parsed[2]}**: ` : "";
      const desc = parsed[3] ?? subject;
      const entry = `- ${scope}${desc} (${hash})`;
      if (type === "feat") groups.New.push(entry);
      else if (type === "perf") groups.Performance.push(entry);
      else if (type === "fix") groups.Fixed.push(entry);
      else groups.Changed.push(entry);
    } else {
      groups.Changed.push(`- ${subject} (${hash})`);
    }
  }
  const sections = [];
  for (const [heading, items] of Object.entries(groups)) {
    if (items.length > 0) sections.push(`### ${heading}\n\n${items.join("\n")}`);
  }
  return sections.join("\n\n").trim();
}

const prevTag = previousTagFor(tag);
const changelogBody = extractChangelogSection(version);
const body = changelogBody ?? buildFromCommits(tag, prevTag);

const hasBullets = /^\s*[-*]\s+\S+/mu.test(body);
if (!body || !hasBullets) {
  console.error(
    `Refusing to publish empty release notes for ${tag}. Add a ## [${version}] section to CHANGELOG.md or include non-release commits.`,
  );
  process.exit(1);
}

const majorMinor = version.split(".").slice(0, 2).map(Number);
const usesCurlInstaller = (majorMinor[0] ?? 0) === 0 && (majorMinor[1] ?? 0) <= 3;

const installBlock = usesCurlInstaller
  ? [
      "Install: `curl -fsSL https://github.com/7sStudio/nimbo/releases/latest/download/install.sh | sh`",
      "Upgrade: `nimbo upgrade` or `brew upgrade nimbo`",
    ].join("\n")
  : [
      "Install: `npm install -g @7sstudio/nimbo` or `brew install 7sStudio/nimbo/nimbo`",
      "Upgrade: `nimbo upgrade` or `brew upgrade nimbo`",
    ].join("\n");

const compareLine = prevTag
  ? `**Full Changelog**: https://github.com/${repoSlug}/compare/${prevTag}...${tag}`
  : "";

const output = [installBlock, body, compareLine].filter(Boolean).join("\n\n");
process.stdout.write(`${output}\n`);
