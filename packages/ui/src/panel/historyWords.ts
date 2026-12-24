// How a version reads in the History view: what it did in a few words, who did it, and the day it belongs to.
import type { AgentProviderId, HistoryChange, HistoryVersion } from "@jsnb/core";
import { AgentProviderId as Providers } from "@jsnb/core";

import { plural } from "../app/models.js";

const verbs = { added: "Added", edited: "Edited", deleted: "Deleted" } as const;

/** "Edited total", "Added 3 cells", "Changed 4 cells", "Moved cells". */
function changeWords(changes: readonly HistoryChange[], moved: boolean): string {
  const [first] = changes;
  if (first === undefined) return moved ? "Moved cells" : "No change";
  const same = changes.every((each) => each.change === first.change);
  const verb = same ? verbs[first.change] : "Changed";
  if (changes.length === 1) return `${verb} ${first.name === "" ? "a cell" : first.name}`;
  return `${verb} ${plural(changes.length, "cell")}`;
}

/** "09:05", with its day when that is not the day of `from`. */
const whenFrom = (iso: string, from: string): string =>
  new Date(iso).toDateString() === new Date(from).toDateString()
    ? clockOf(iso)
    : `${dayOf(iso)} ${clockOf(iso)}`;

/** What the version did: an agent's by what it was asked; `times` says when the version a restore went back to was. */
export function versionWords(version: HistoryVersion, times?: ReadonlyMap<number, string>): string {
  const { kind, prompt, changes, moved } = version;
  if (kind === "first") return "First version";
  if (kind === "restore") {
    const [only] = changes;
    if (changes.length === 1 && only !== undefined && only.change !== "deleted")
      return `Restored ${only.name === "" ? "a cell" : only.name}`;
    const at = version.from === undefined ? undefined : times?.get(version.from);
    return at === undefined
      ? "Went back to an earlier version"
      : `Went back to ${whenFrom(at, version.at)}`;
  }
  if (kind === "undo")
    return `Undid ${changes.length === 1 ? (changes[0]?.name ?? "") || "a change" : "changes"}`;
  const asked = prompt?.split("\n").find((line) => line.trim() !== "");
  return asked?.trim() ?? changeWords(changes, moved);
}

/** "You", "claude", "Another program". */
export const authorWords = ({ by, agent }: Pick<HistoryVersion, "by" | "agent">): string =>
  by === "external" ? "Another program" : by === "user" ? "You" : (agent ?? "An agent");

/** The provider whose mark stands for the agent ("claude-code" is Claude); null for one nimbo does not know. */
export const providerOf = (agent: string | undefined): AgentProviderId | null =>
  Providers.options.find((id) => agent?.startsWith(id) === true) ?? null;

/** Its cells by name, for the tooltip: "total, chart and 2 more". */
export function cellWords(changes: readonly HistoryChange[]): string {
  const names = changes.map((each) => each.name).filter((name) => name !== "");
  const shown = names.slice(0, 4).join(", ");
  return names.length > 4 ? `${shown} and ${String(names.length - 4)} more` : shown;
}

/** Lines added and removed, over its cells. */
export const lineCounts = (
  changes: readonly HistoryChange[],
): { readonly added: number; readonly removed: number } => ({
  added: changes.reduce((sum, each) => sum + each.added, 0),
  removed: changes.reduce((sum, each) => sum + each.removed, 0),
});

const two = (value: number): string => String(value).padStart(2, "0");

/** "14:02". */
export function clockOf(iso: string): string {
  const at = new Date(iso);
  return `${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** "Today", "Yesterday", "Mon, 12 Jan". */
export function dayOf(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const start = (date: Date): number =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(now) - start(at)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return at.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
}

export type Day = { readonly day: string; readonly versions: readonly HistoryVersion[] };

/** The versions, the latest first, under their days. */
export function byDay(versions: readonly HistoryVersion[], now: Date = new Date()): readonly Day[] {
  const days: { day: string; versions: HistoryVersion[] }[] = [];
  for (const version of versions) {
    const day = dayOf(version.at, now);
    const last = days.at(-1);
    if (last?.day === day) last.versions.push(version);
    else days.push({ day, versions: [version] });
  }
  return days;
}
