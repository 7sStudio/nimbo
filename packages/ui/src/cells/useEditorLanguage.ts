// A code cell editor's side of the language service: its underlines (the service's list
// when it gave one, else the last run's syntax error, applied while nothing typed is unsent), its LSP extensions once
// the chunk is loaded (editor/language/host.ts loads it when the first code editor mounts, and again on a focus after a
// failed load).
import type { Diagnostic } from "@jsnb/core";
import type { Compartment } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { watch } from "vue";

import { loadLanguage, mountLanguage } from "../editor/language/host";
import type { SyntaxPlace } from "../editor/lint";
import { markDiagnostics } from "../editor/lint";

type Props = {
  readonly cell?: string | undefined;
  readonly language: "code" | "markdown";
  readonly syntax: SyntaxPlace | null;
  readonly pending: boolean;
};

function sameDiagnostics(
  a: readonly Diagnostic[] | null,
  b: readonly Diagnostic[] | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === undefined || y === undefined) return false;
    if (
      x.code !== y.code ||
      x.severity !== y.severity ||
      x.message !== y.message ||
      x.source !== y.source ||
      x.range.start.line !== y.range.start.line ||
      x.range.start.character !== y.range.start.character ||
      x.range.end.line !== y.range.end.line ||
      x.range.end.character !== y.range.end.character
    )
      return false;
  }
  return true;
}

export function useEditorLanguage(
  props: Props,
  view: () => EditorView | undefined,
  diagnostics: () => readonly Diagnostic[] | null,
) {
  let unmount: (() => void) | undefined;
  let lastDiagnostics: readonly Diagnostic[] | null = diagnostics();
  let lastPending = props.pending;
  const underline = (): Promise<void> => markDiagnostics(view, props.syntax, diagnostics());
  watch(
    () => [diagnostics(), props.pending] as const,
    ([nextDiagnostics, pending]) => {
      const changed = !sameDiagnostics(lastDiagnostics, nextDiagnostics) || lastPending !== pending;
      lastDiagnostics = nextDiagnostics;
      lastPending = pending;
      if (changed && !pending) void underline();
    },
  );
  return {
    underline,
    /** The service's marks follow the text until its next list; without one, the run's error goes on a change. */
    hasList: (): boolean => diagnostics() !== null,
    mounted: (mountedView: EditorView, part: Compartment): void => {
      void underline();
      if (props.cell !== undefined && props.language === "code")
        unmount = mountLanguage(props.cell, mountedView, part);
    },
    focused: (): void => {
      if (props.language === "code") loadLanguage();
    },
    unmounted: (): void => unmount?.(),
  };
}
