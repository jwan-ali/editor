// The editor's `labels` for the components under it; one mounted alone reads the defaults.

import { getContext, setContext } from "svelte";
import { contextMenuRegistry, type MenuAction } from "./editor-menus.js";
import { DEFAULT_MESSAGES, type EditorMessages } from "./messages.js";
import type { EditorLabels, MenuActionLabelId } from "./types.js";

const KEY = Symbol("ed-labels");

export type LabelsContext = {
  labels: () => EditorLabels | undefined;
  messages: Readonly<EditorMessages>;
};

export function provideLabels(context: LabelsContext): void {
  setContext(KEY, context);
}

/** For a component mounted by hand, which inherits no context. */
export function labelsContextMap(context: LabelsContext | undefined): Map<symbol, LabelsContext> {
  return new Map(context ? [[KEY, context]] : []);
}

/** A built-in button in the host's words; a host's own action under that id keeps its label. */
export function menuActionLabel(action: MenuAction, labels: EditorLabels | undefined): string {
  const name =
    contextMenuRegistry[action.id] === action
      ? labels?.menuActions?.[action.id as MenuActionLabelId]
      : undefined;
  return name ?? action.label;
}

export function useLabels(): LabelsContext {
  return (
    getContext<LabelsContext | undefined>(KEY) ?? {
      labels: () => undefined,
      messages: DEFAULT_MESSAGES,
    }
  );
}
