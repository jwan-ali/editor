// The editor's wording for the components under it; one mounted alone reads the defaults.

import { getContext, setContext } from "svelte";
import { contextMenuRegistry, type MenuAction } from "./menu-actions.js";
import { liveMessages, type EditorMessages } from "./messages.js";
import { liveNames, type EditorNames } from "./names.js";
import type { EditorLabels, MenuActionLabelId } from "./types.js";

const KEY = Symbol("ed-labels");

export type LabelsContext = {
  /** The host's object as passed, for the wording whose defaults sit with their catalog. */
  labels: () => EditorLabels | undefined;
  names: EditorNames;
  messages: Readonly<EditorMessages>;
  /** A built-in button in the host's words; a host's own action under that id keeps its label. */
  actionName: (action: MenuAction) => string;
};

export function createLabels(labels: () => EditorLabels | undefined): LabelsContext {
  return {
    labels,
    names: liveNames(labels),
    messages: liveMessages(() => labels()?.messages),
    actionName: (action) =>
      (contextMenuRegistry[action.id] === action &&
        labels()?.menuActions?.[action.id as MenuActionLabelId]) ||
      action.label,
  };
}

const DEFAULTS = createLabels(() => undefined);

export function provideLabels(context: LabelsContext): void {
  setContext(KEY, context);
}

/** For a component mounted by hand, which inherits no context. */
export function labelsContextMap(context: LabelsContext | undefined): Map<symbol, LabelsContext> {
  return new Map(context ? [[KEY, context]] : []);
}

export function useLabels(): LabelsContext {
  return getContext<LabelsContext | undefined>(KEY) ?? DEFAULTS;
}
