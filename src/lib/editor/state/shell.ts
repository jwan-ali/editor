// Every store of an editor, wired together: panel, toolbar, find, bubble, caret tick, tooltip and
// table grid. `Editor.svelte` keeps the props, the DOM and the mount, and the upload store, which
// needs its props.
//
// What happens when a panel opens or closes runs through `panel.setPanelHooks`, not through
// effects. See docs/details/editor-shell.md.

import type { Component } from "svelte";
import { Highlighter, Palette } from "@lucide/svelte";
import type { Editor } from "@tiptap/core";
import type { ActiveMenus } from "../menu-config";
import { createEditorActions, runSettled } from "../actions";
import { TEXT_COLORS, HIGHLIGHT_COLORS } from "../constants";
import { createPanelState, isCtxPaletteMenu, type PaletteId } from "./panel.svelte";
export type { PaletteId };
import { createToolbarState } from "./toolbar.svelte";
import { createFindState } from "./find.svelte";
import { createBubbleState } from "./bubble.svelte";
import { createCaretTick } from "./caret-tick.svelte";
import { createTooltipState } from "./tooltip.svelte";
import { createTableGridState } from "./table-grid.svelte";
import { createLiveMessage } from "./live-message.svelte";
import { fireAndForget } from "./defer";
import type { EditorMessages } from "../messages";
import type { EditorNames } from "../names";
import type { EditorLabels } from "../types";

/** What a colour panel shows, for the toolbar's and for the bubble's. */
export type PaletteConfig = {
  /** The toolbar control that opens it: the panel is called what that button is. */
  action: keyof EditorNames["toolbarActions"];
  icon: Component;
  colors: readonly string[];
  current: () => string | null;
  pick: (hex: string | null) => void;
  /** The `MenuId` this palette opens under when a BUBBLE row asks for it. */
  ctxId: PaletteId;
};

type EditorShellOpts = {
  /** Read lazily: the instance only exists after the tiptap chunk loads. */
  getEditor: () => Editor | null;
  getReadonly: () => boolean;
  getMenus: () => ActiveMenus;
  /** App chrome height for the readonly find-bar clamp. */
  getHeaderHeight: () => number;
  getContainerEl: () => HTMLElement | null | undefined;
  getWrapEl: () => HTMLElement | null | undefined;
  getLabels: () => EditorLabels | undefined;
  messages: Readonly<EditorMessages>;
  /** Host mirror: fires on find-bar transitions while readonly. */
  onFindOpen?: (open: boolean) => void;
};

export function createEditorShellState(opts: EditorShellOpts) {
  const { getEditor, getReadonly, getMenus } = opts;

  const actions = createEditorActions(getEditor);

  const panel = createPanelState({
    getReadonly,
    getHeaderHeight: opts.getHeaderHeight,
  });

  const { messages } = opts;
  const toolbar = createToolbarState(getEditor, opts.getLabels);

  const find = createFindState({
    messages,
    getEditor,
    getContainerEl: opts.getContainerEl,
    getReadonly,
    panel,
    getHeaderHeight: opts.getHeaderHeight,
  });
  panel.setPanelHooks(find.panelHooks);

  // Counts the transactions, for whoever reads the editor in a derived. See
  // docs/details/editor-bubbles-actions.md §The caret tick.
  const caretTick = createCaretTick();

  const bubble = createBubbleState({
    getEditor,
    getContainerEl: opts.getContainerEl,
    getReadonly,
    getOpenMenu: () => panel.openMenu,
    getMenus,
    caretTick,
    // A palette the bubble opened closes with it.
    closeOrphanPalettes: () => {
      if (isCtxPaletteMenu(panel.openMenu)) panel.closeMenu();
    },
  });
  // The shell is the only wiring site for the panel hooks.
  panel.setPanelHooks(bubble.link.panelHooks);

  // Told about an open only while reading, when the page may want to dim its own controls, and
  // about a close always.

  // The hook also runs when an open bar is opened again; the host hears of it once.
  let findMirrorOpen = false;
  const mirrorFindOpen = (open: boolean) => {
    if (findMirrorOpen === open) return;
    findMirrorOpen = open;
    opts.onFindOpen?.(open);
  };

  // The table handles' own channel, so that a drop target and a "Copied" do not cut each other off.
  const bandLive = createLiveMessage();

  const tooltip = createTooltipState({ getRootEl: opts.getWrapEl });
  // Only while the grid holds the slot: otherwise Escape would focus the trigger of the panel that
  // replaced it.
  const tableGrid = createTableGridState(
    getEditor,
    () => panel.closeIfMenu("table"),
    () => (panel.openMenu === "table" ? panel.openTriggerEl : null),
  );

  // Everything the shell does when a panel opens or closes.
  panel.setPanelHooks({
    onOpen: (id) => {
      if (id === "find" && getReadonly()) mirrorFindOpen(true);
      // The preview outlives the panel.
      if (id === "table") tableGrid.hover = null;
      // With the menus off there is no bubble for it to belong to.
      if (isCtxPaletteMenu(id) && !getMenus().enabled) panel.closeMenu();
    },
    onClose: (id) => {
      if (id === "find") mirrorFindOpen(false);
    },
  });

  // The toolbar's and the bubble's palettes. `current` is a getter, so that the marked swatch
  // follows the caret.
  /** The two palettes differ only in name, icon, swatches, reported color and command. */
  const makePalette = (
    key: "color" | "highlight",
    look: Pick<PaletteConfig, "action" | "icon" | "colors" | "ctxId">,
    run: (hex: string | null) => boolean | Promise<boolean>,
  ): PaletteConfig => ({
    ...look,
    current: () => toolbar.tb[key],
    pick: (hex) => {
      // Closed first, and a pick that was refused is announced.
      panel.closeMenu();
      // Said only if no other panel has opened since.
      const epoch = panel.openEpoch;
      fireAndForget(
        Promise.resolve(runSettled(key, () => run(hex))).then((ok) => {
          if (!ok) panel.announceIfOpen(epoch, messages.actionFailed);
        }),
      );
    },
  });

  const TEXT_PALETTE = makePalette(
    "color",
    { action: "textColor", icon: Palette, colors: TEXT_COLORS, ctxId: "ctxColor" },
    (hex) => actions.applyTextColor(hex),
  );
  const HIGHLIGHT_PALETTE = makePalette(
    "highlight",
    { action: "highlight", icon: Highlighter, colors: HIGHLIGHT_COLORS, ctxId: "ctxHighlight" },
    (hex) => actions.applyHighlight(hex),
  );
  const palettes: Record<PaletteId, PaletteConfig> = {
    color: TEXT_PALETTE,
    ctxColor: TEXT_PALETTE,
    highlight: HIGHLIGHT_PALETTE,
    ctxHighlight: HIGHLIGHT_PALETTE,
  };

  function destroy() {
    // The bubble and the panel close themselves in their own `destroy()`.
    tableGrid.destroy();
    bandLive.destroy();
    toolbar.destroy();
    bubble.destroy();
    // After the bubble, which is the writer: the counter is the shell's, and it
    // stays live for every other consumer until the shell itself goes.
    caretTick.destroy();
    tooltip.destroy();
    find.destroy();
    // Last, because the others are registered in it.
    panel.destroy();
  }

  return {
    panel,
    toolbar,
    find,
    bubble,
    caretTick,
    tooltip,
    tableGrid,
    actions,
    palettes,
    announceBand: bandLive.announce,
    get bandLiveMessage() {
      return bandLive.message;
    },
    destroy,
  };
}
