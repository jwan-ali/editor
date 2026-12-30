// What the two table surfaces share: `TableHandles` (rows and columns) and `TableCellHandle`
// (merge/split). Each keeps its own target and its own pointer rules in a store built on this.
// See docs/details/editor-tables.md §The shared surface.

import type { Editor } from "@tiptap/core";
import { editorMenus, type ActiveMenus } from "../menu-config";
import type { MenuAction } from "../menu-actions";
import { eventInsideContainer, scrollMovesContainer } from "../menu-dom";
import type { EditorMessages } from "../messages";
import { makeEditorSeam } from "../panel-focus";
import { createLatch, reportDegradation } from "./defer";
import { createTableBubble } from "./table-bubble.svelte";

export type TableSurfaceProps = {
  /** The live instance, or `null` before it resolves. A value, not a getter: it is the reactive
   * edge that re-runs the subscriptions when the async editor arrives. */
  editor?: Editor | null;
  menus?: ActiveMenus;
  /** The editor's scroll container. Pointer moves outside it skip the geometry work; without
   * one, as in tests, nothing is gated. */
  getContainerEl?: () => HTMLElement | null | undefined;
  /** Says something through the editor's polite live region. Required: the outcome of an action
   * or a reorder reaches assistive tech only here. */
  announce: (message: string) => void;
};

export type TableSurfaceOptions<Props extends TableSurfaceProps = TableSurfaceProps> = {
  /** The component's props, read at each use so that a changed prop is seen. */
  getProps: () => Props;
  /** The bubble's DOM id, from the component's `$getProps().id()`. */
  bubbleId: string;
  messages: Readonly<EditorMessages>;
};

/** One button of a table bubble, for `TableBubble.svelte`. */
export type TableBubbleRow = {
  action: MenuAction;
  /** The accessible name and the tip. */
  label: string;
  /** `undefined` for a button that is not a toggle. */
  pressed?: boolean;
  /** Draws a separator before it. */
  divided?: boolean;
};

type EditorEvent = "selectionUpdate" | "transaction";

export function createTableSurface(
  { getProps, bubbleId, messages }: TableSurfaceOptions,
  /** See `createTableBubble`. */
  contentKey?: () => unknown,
) {
  const { activeEditor, focusDocument } = makeEditorSeam(() => getProps().editor ?? null);
  const getContainerEl = () => getProps().getContainerEl?.();
  const bubble = createTableBubble({ id: bubbleId, getEditor: activeEditor, contentKey });
  const alive = createLatch();

  return {
    activeEditor,
    focusDocument,
    bubble,
    /** Closed by `destroy`: every async continuation asks it before it writes. */
    alive,
    get menus() {
      return getProps().menus ?? editorMenus;
    },
    getContainerEl,
    /** Whether the event is in the editor. True when there is no container to ask. */
    containsEvent(e: Event) {
      const container = getContainerEl();
      return !container || eventInsideContainer(container, e);
    },
    /** A scroll that cannot have moved the table. */
    isForeignScroll(e: Event) {
      return e.type === "scroll" && !scrollMovesContainer(e, getContainerEl());
    },
    announce: (message: string) => getProps().announce(message),
    /** Announces an action's outcome, and logs a refusal under `declined`. */
    report(ok: boolean, declined: string) {
      if (!ok) reportDegradation(declined);
      getProps().announce(ok ? messages.tableUpdated : messages.actionFailed);
    },
    /** Subscribes for an `$effect` and returns its cleanup, or `undefined` with no live editor. */
    listen(handlers: Partial<Record<EditorEvent, () => void>>): (() => void) | undefined {
      const editor = activeEditor();
      // Both halves: `on` without `off` would leave the handlers on the editor for good.
      if (!editor || typeof editor.on !== "function" || typeof editor.off !== "function") return;
      const entries = Object.entries(handlers) as [EditorEvent, () => void][];
      for (const [name, handler] of entries) editor.on(name, handler);
      return () => {
        for (const [name, handler] of entries) editor.off(name, handler);
      };
    },
    destroy() {
      alive.close();
      bubble.destroy();
    },
  };
}
