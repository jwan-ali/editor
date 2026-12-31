// What a context-menu action is, and the built-in ones.
// See docs/details/editor-context-menus.md.

import type { Component } from "svelte";
import type { Editor } from "@tiptap/core";
import {
  ArrowUpRight,
  Copy,
  Eraser,
  Link as LinkIcon,
  Pencil,
  Trash2,
  Unlink,
} from "@lucide/svelte";
import { copyText } from "./clipboard.js";
import { PALETTE_LABELS, type PaletteId } from "./constants.js";
import { FORMATS } from "./formats.js";
import { openInNewTab } from "./link-commands.js";
import { isRenderableHref } from "./link-url.js";
import { editorMount } from "./editor-dom.js";
import { deleteImageAtElement, focusedChain, selectElement } from "./selection-commands.js";
import type { BubbleTargetType, MenuTargetType } from "./menu-config.js";
import { TABLE_BAND, type TableAction } from "./table-commands.js";
import { warnOnce } from "./warn-once.js";

/**
 * What an action gets. `el`, `href` and `src` are there when the menu has a real anchor: a
 * hovered link or image, or a text selection. The table's actions work from the caret alone.
 */
export type ContextMenuActionCtx = {
  editor: Editor;
  type: MenuTargetType;
  el?: HTMLElement;
  /** `''` for a link whose URL the editor refuses to open. */
  href?: string;
  src?: string;
  /** Aborted by `setValue`, `readonly`, `disabled` and unmount. Check it after an `await`. */
  signal: AbortSignal;
};

/** A host's own menu button, passed to one editor through its `actions` prop. */
export type ContextMenuAction = {
  id: string;
  label: string;
  icon?: Component;
  /** The menu it joins, after the built-in buttons. Table menus take no host actions. */
  menu: BubbleTargetType;
  /** `false` means it failed. */
  run: (ctx: ContextMenuActionCtx) => void | boolean | Promise<void | boolean>;
  /** Makes it a toggle button. */
  pressed?: (ctx: ContextMenuActionCtx) => boolean;
  /** It copies to the clipboard: confirm it, keep the menu open, offer it in code blocks. */
  copies?: boolean;
  /** Disabled while the link or image URL is unsafe. */
  needsSafeHref?: boolean;
  /** It changes nothing, so it is also offered in readonly. */
  showInReadonly?: boolean;
  /** Destructive action: renders with danger styling + a preceding divider. */
  danger?: boolean;
};

/**
 * A menu row as the surfaces render and dispatch it. The built-ins may act through component
 * state (`hook`) or open a swatch palette (`palette`) instead of having a `run`.
 */
export type MenuAction = Omit<ContextMenuAction, "menu" | "run"> & {
  run?: ContextMenuAction["run"];
  hook?: "editLink" | "bubbleLink" | "editImage";
  palette?: PaletteId;
};

/** Strictly `true`, because a plain-JS host may pass anything. The one reading of the flag, for
 * both the rows that are shown and the actions that are run. */
export function actionAllowedInReadonly(action: Pick<MenuAction, "showInReadonly">): boolean {
  return action.showInReadonly === true;
}

const markAction = (id: "bold" | "italic" | "strike" | "code"): MenuAction => ({
  id,
  label: FORMATS[id].label,
  icon: FORMATS[id].icon,
  pressed: ({ editor }) => editor.isActive(id),
  run: ({ editor }) => FORMATS[id].toggle(focusedChain(editor)).run(),
});

/** The caret's form of each table action. The band bubble runs `TABLE_BAND`'s command itself. */
const tableActions = Object.fromEntries(
  Object.entries<TableAction>(TABLE_BAND).map(([id, { label, icon, danger, command }]) => [
    id,
    { id, label, icon, danger, run: ({ editor }) => command(editor) } satisfies MenuAction,
  ]),
);

/**
 * The built-in actions by id. Exported for this module's own files, and on no entry point: a
 * host that reached the map could change every later editor. Its own go through `actions`.
 */
export const contextMenuRegistry: Record<string, MenuAction> = {
  open: {
    id: "open",
    label: "Open",
    icon: ArrowUpRight,
    showInReadonly: true,
    needsSafeHref: true,
    run: ({ editor, href, src }) => {
      const url = href ?? src;
      // Its button is disabled then, but a dispatch can still arrive with a stale anchor.
      if (!isRenderableHref(url)) return false;
      openInNewTab(url, editorMount(editor));
      return true;
    },
  },
  copy: {
    id: "copy",
    label: "Copy URL",
    icon: Copy,
    showInReadonly: true,
    needsSafeHref: true,
    copies: true,
    run: ({ editor, href, src }) => {
      const url = href ?? src;
      // Nor to the clipboard: a `javascript:` URL only has to be pasted somewhere that runs it.
      if (!isRenderableHref(url)) return false;
      return copyText(url, editorMount(editor));
    },
  },
  copyText: {
    id: "copyText",
    label: "Copy",
    icon: Copy,
    showInReadonly: true,
    copies: true,
    run: ({ editor }) => {
      const { from, to, empty } = editor.state.selection;
      if (empty) return false;
      return copyText(editor.state.doc.textBetween(from, to, " "), editorMount(editor));
    },
  },
  editLink: { id: "editLink", label: "Edit", icon: Pencil, hook: "editLink" },
  removeLink: {
    id: "removeLink",
    label: "Remove",
    icon: Unlink,
    danger: true,
    run: ({ editor, el }) => {
      if (!el) return false;
      // Guarded: a detached anchor must not clear the caret's link.
      if (!selectElement(editor, el)) return false;
      return focusedChain(editor).extendMarkRange("link").unsetLink().run();
    },
  },
  editImage: { id: "editImage", label: "Edit alt text", icon: Pencil, hook: "editImage" },
  removeImage: {
    id: "removeImage",
    label: "Remove",
    icon: Trash2,
    danger: true,
    run: ({ editor, el }) => {
      if (!el) return false;
      return deleteImageAtElement(editor, el);
    },
  },
  ...tableActions,
  bold: markAction("bold"),
  italic: markAction("italic"),
  strike: markAction("strike"),
  code: markAction("code"),
  bubbleLink: { id: "bubbleLink", label: "Link", icon: LinkIcon, hook: "bubbleLink" },
  color: { id: "color", label: PALETTE_LABELS.color, palette: "color" },
  highlight: { id: "highlight", label: PALETTE_LABELS.highlight, palette: "highlight" },
  clear: {
    id: "clear",
    label: "Clear formatting",
    icon: Eraser,
    // Marks only: on a text selection, losing a heading would surprise. The toolbar's button
    // clears both, and its label says so.
    run: ({ editor }) => focusedChain(editor).unsetAllMarks().run(),
  },
};
Object.setPrototypeOf(contextMenuRegistry, null);
for (const action of Object.values(contextMenuRegistry)) Object.freeze(action);

/** The built-in action with this id. `hasOwn`, so that `toString` is not one. */
export function lookupContextAction(id: string): MenuAction | undefined {
  return Object.hasOwn(contextMenuRegistry, id) ? contextMenuRegistry[id] : undefined;
}

/** {@link lookupContextAction}, with a DEV warning for an id there is no action for. */
export function lookupOrWarn(id: string): MenuAction | null {
  const action = lookupContextAction(id);
  if (!action) warnOnce(`unknown-action:${id}`, unknownContextActionWarning(id));
  return action ?? null;
}

export function unknownContextActionWarning(id: string): string {
  return `Editor: unknown context-menu action "${id}" — dropped.`;
}

/** A dispatch with an anchor and no `type` still runs, with the type its anchor implies. */
export function missingContextTypeWarning(id: string): string {
  return `Editor: context action "${id}" ran with an anchor but no type — supply ctx.type.`;
}

/** For an action that threw or rejected, not for one that declined with `false`. Without the
 * `Editor:` prefix, which `reportDegradation` adds. */
export function contextActionFailedMessage(id: string): string {
  return `context action "${id}" failed.`;
}
