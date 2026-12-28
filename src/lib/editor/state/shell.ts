// Editor shell state — the store graph Editor.svelte keeps out of itself
// (panel, toolbar, find, bubble, caret tick, tooltip and table grid), their cross-wiring
// via panel hooks, and the palette config map. The component keeps only
// props, DOM bindings, the mount lifecycle and the template; everything here
// is runes state with injected getters, so it is testable without a mounted
// editor (same idiom as the individual state modules).
//
// Creation order matters twice: the bubble (context-menu state) needs a lazy
// `getOpenMenu` handle on the panel, and both domain states register their
// choreography onto the panel via setPanelHooks once both exist. The panel hooks
// then carry ALL open/close choreography — find (seed/focus/clear), the toolbar
// link form, the host's onfindopenchange mirror — with no $effect watching `openMenu`.
//
// Hook registrations are shell-lifetime: the panel is created inside the
// shell and dies with it, and `panel.destroy()` drains the registrations. The
// shell owns every store it creates and fans teardown out from one place. Upload
// state is owned by the component (Editor.svelte creates it with the live
// `doUpload` closure) and destroyed there — not here — so swapping `uploadUrl`
// never recreates shell state.

import type { Editor } from "@tiptap/core";
import type { EditorMenusConfig } from "../editor-menus";
import { createEditorActions, runSettled } from "../actions";
import { TEXT_COLORS, HIGHLIGHT_COLORS, PALETTE_LABELS } from "../constants";
import { createPanelState, isCtxPaletteMenu, type PaletteId } from "./panel.svelte";
// Re-exported for `PanelSwitch.svelte`, which types the `palettes` record it is
// handed. The id is declared in `panel.svelte.ts` (which owns the `MenuId`
// vocabulary) and there is deliberately no second copy of the four names here.
export type { PaletteId };
import { createToolbarState } from "./toolbar.svelte";
import { createFindState } from "./find.svelte";
import { createContextMenuState } from "./context-menu.svelte";
import { createCaretTick } from "./caret-tick.svelte";
import { createTooltipState } from "./tooltip.svelte";
import { createTableGridState } from "./table-grid.svelte";
import { createLiveMessage } from "./live-message.svelte";
import { fireAndForget } from "./defer";
import { DEFAULT_MESSAGES, type EditorMessages } from "../messages";
import type { EditorLabels } from "../types";

/** Config for one swatch palette panel (toolbar slot and bubble slot share it).
 *
 * Exported because `PanelSwitch.svelte` — the panel dispatcher — types the
 * `palettes` record it reads, and a structural copy of this shape would be a
 * second definition of the palette config, which is exactly what the `palettes`
 * map exists to stop. */
export type PaletteConfig = {
  label: string;
  colors: readonly string[];
  current: () => string | null;
  pick: (hex: string | null) => void;
  /** The `MenuId` this palette opens under when a BUBBLE row asks for it.
   *
   * Data, not a second table: `ContextBubble` used to carry its own
   * `Record<PaletteId, {id, icon}>` mapping the four ids onto two `ctx*`
   * panels, which meant a fifth palette had to be added in two places with
   * nothing checking they agreed. The icon stays in the component — it is a
   * rendering fact — but the SLOT is part of the palette's own identity. */
  ctxId: PaletteId;
};

type EditorShellOpts = {
  /** Read lazily: the instance only exists after the tiptap chunk loads. */
  getEditor: () => Editor | null;
  getReadonly: () => boolean;
  getMenus: () => EditorMenusConfig;
  /** App chrome height for the readonly find-bar clamp. */
  getHeaderHeight: () => number;
  getContainerEl: () => HTMLElement | null | undefined;
  getWrapEl?: () => HTMLElement | null | undefined;
  getLabels?: () => EditorLabels | undefined;
  messages?: Readonly<EditorMessages>;
  /** Host mirror: fires on find-bar transitions while readonly. */
  onFindOpen?: (open: boolean) => void;
};

export function createEditorShellState(opts: EditorShellOpts) {
  const { getEditor, getReadonly, getMenus } = opts;

  const actions = createEditorActions(getEditor);

  const panel = createPanelState({
    getReadonly,
    headerHeight: opts.getHeaderHeight,
  });

  const messages = opts.messages ?? DEFAULT_MESSAGES;
  const toolbar = createToolbarState(getEditor, opts.getLabels);

  const find = createFindState({
    messages,
    getEditor,
    getContainerEl: opts.getContainerEl,
    getReadonly,
    getPanel: () => panel,
    getHeaderHeight: opts.getHeaderHeight,
  });
  panel.setPanelHooks(find.panelHooks);

  // The per-transaction counter, owned HERE because it is an editor-wide signal
  // rather than a bubble's: the bubble's editor-reading deriveds and
  // `Editor.svelte`'s layout hint both read it, and the bubble is one of its
  // consumers rather than its home. See docs/details/editor-bubbles.md §The caret
  // tick.
  const caretTick = createCaretTick();

  const bubble = createContextMenuState({
    getEditor,
    getContainerEl: opts.getContainerEl,
    getReadonly,
    getOpenMenu: () => panel.openMenu,
    getMenus,
    caretTick,
    // Palettes opened from the selection bubble are subordinate to it:
    // when the bubble dies (any path — selection change, outside press,
    // blur, Escape, scroll-away), any ctx* palette dies with it.
    closeOrphanPalettes: () => {
      if (isCtxPaletteMenu(panel.openMenu)) panel.closeMenu();
    },
  });
  // Canonical hook wiring (uniform with find.panelHooks): the bubble exposes
  // panelHooks; the shell is the only wiring site.
  panel.setPanelHooks(bubble.panelHooks);

  // Readonly host mirror: onfindopenchange reports an open only while readonly (the
  // view page blurs surrounding chrome while the bar is up; edit pages keep
  // chrome interactive). A close is reported in any mode, so leaving readonly
  // with the bar open cannot strand the host at `true`.

  // The mirror is a TRANSITION for the host (it blurs surrounding chrome), but
  // the hooks fire per OPEN — and `openMenuForced` re-enters `openHooks` for a
  // slot that is already open, which is exactly its purpose. The latch keeps the
  // host from seeing `true` twice for one open, and from a `false` it never had a
  // `true` for.
  let findMirrorOpen = false;
  const mirrorFindOpen = (open: boolean) => {
    if (findMirrorOpen === open) return;
    findMirrorOpen = open;
    opts.onFindOpen?.(open);
  };

  // The BAND's own announcement channel. It is a third region rather than the
  // bubble's, for the reason the panel family got its own: a drag's drop target
  // and a copy confirmation on one region would retire each other's sentence.
  const bandLive = createLiveMessage();

  const tooltip = createTooltipState({ getRootEl: opts.getWrapEl });
  // Scoped closer AND a scoped trigger — see `createTableGridState`'s parameter
  // notes. The trigger's scope is the half that is easy to miss: the closer
  // refuses when the slot has moved on, but `handleEscape` focuses the trigger
  // it is handed unconditionally, so an unscoped getter would move focus onto
  // whichever panel replaced this one.
  const tableGrid = createTableGridState(
    getEditor,
    () => panel.closeIfMenu("table"),
    () => (panel.openMenu === "table" ? panel.openTriggerEl : null),
  );

  // The shell's OWN reactions, in ONE registration. The readonly mirror, the
  // grid's fresh-hover reset and the ctx-palette guard all answer "what
  // happens when a panel opens", and reading that answer used to mean
  // reconstructing it from three call sites that each spelled their own
  // inline predicate. Registration order against `find`/`bubble` is unchanged
  // (this still registers last), and so is the order within `onOpen`.
  panel.setPanelHooks({
    onOpen: (id) => {
      if (id === "find" && getReadonly()) mirrorFindOpen(true);
      // Re-opening the grid starts with a fresh hover: the hover survives
      // the panel being closed (Escape mid-hover), so the hook — not the
      // state — is what resets it on open.
      if (id === "table") tableGrid.tableHover = null;
      // A `ctx*` palette is opened from the selection bubble, and the
      // bubble is never opened while menus are disabled — so with the
      // config off, a displaced ctx palette has no owner left. A hook, not
      // an `$effect` in Editor.svelte writing `panel.openMenu`: the slot is
      // the single source of truth and a hook cannot be bypassed.
      if (isCtxPaletteMenu(id) && !getMenus().enabled) panel.closeMenu();
    },
    onClose: (id) => {
      if (id === "find") mirrorFindOpen(false);
    },
  });

  // Palette configs — the toolbar and the selection bubble open the same
  // palette under different MenuId slots (color/ctxColor via the toolbar's
  // getOpenMenu handle, highlight/ctxHighlight), so the template collapses
  // four render blocks into one map lookup. `current` is a getter: the
  // template must read `toolbar.tb.*` on every evaluation or the active
  // swatch stops tracking the caret's color.
  /** The two palettes differ only in name, swatches, reported color and command. */
  const makePalette = (
    label: string,
    colors: readonly string[],
    ctxId: PaletteId,
    current: () => string | null,
    key: "color" | "highlight",
    run: (hex: string | null) => boolean | Promise<boolean>,
  ): PaletteConfig => ({
    label,
    colors,
    ctxId,
    current,
    pick: (hex) => {
      // Close first (the pick's own feedback), then the other half: a pick that
      // DECLINES — readonly, a torn-down editor — used to close and say nothing.
      // `runSettled` is the module's one "did it work" ladder; `Promise.resolve`
      // because it answers a plain `boolean` when the command is synchronous.
      panel.closeMenu();
      // The ticket this pick was made on. The failure is announced by a
      // continuation, and a continuation must not speak for a surface the user
      // has since opened — the gate `ContextBubble.runBubbleAction` applies with
      // `stillOnTarget`. `openEpoch` moves only on an OPEN, so the common
      // close-then-settle path still speaks.
      const epoch = panel.openEpoch;
      fireAndForget(
        Promise.resolve(runSettled(key, () => run(hex))).then((ok) => {
          if (!ok) panel.announceIfOpen(epoch, messages.actionFailed);
        }),
      );
    },
  });

  const TEXT_PALETTE = makePalette(
    PALETTE_LABELS.color,
    TEXT_COLORS,
    "ctxColor",
    () => toolbar.tb.color,
    "color",
    (hex) => actions.applyTextColor(hex),
  );
  const HIGHLIGHT_PALETTE = makePalette(
    PALETTE_LABELS.highlight,
    HIGHLIGHT_COLORS,
    "ctxHighlight",
    () => toolbar.tb.highlight,
    "highlight",
    (hex) => actions.applyHighlight(hex),
  );
  const palettes: Record<PaletteId, PaletteConfig> = {
    color: TEXT_PALETTE,
    ctxColor: TEXT_PALETTE,
    highlight: HIGHLIGHT_PALETTE,
    ctxHighlight: HIGHLIGHT_PALETTE,
  };

  function destroy() {
    // No `bubble.close()` first: `close()` is exactly `setMenu(null)`, which is
    // the last act of `bubble.destroy()` below — the same argument as the
    // missing `panel.closeMenu()`, and the reason the funnel stays the only
    // writer.
    // Reset the slot + hover so a remounted host never inherits a stale open
    // panel or preview. `panel.destroy()` then drops the trigger map and both
    // hook registries, so the fan-out below is the only teardown path.
    //
    // No `unsub*()` calls here: `panel.setPanelHooks` owns its disposers and
    // drains them, so there is nothing for this caller to forget.
    //
    // And no `panel.closeMenu()` first: `panel.destroy()` runs `closeMenu()`
    // itself, before it empties the registries — which is the ordering its own
    // docstring argues is load-bearing. Calling it here too would run the whole
    // close choreography twice.
    tableGrid.destroy();
    bandLive.destroy();
    toolbar.destroy();
    bubble.destroy();
    // After the bubble, which is the writer: the counter is the shell's, and it
    // stays live for every other consumer until the shell itself goes.
    caretTick.destroy();
    tooltip.destroy();
    find.destroy();
    // Last: the panel's registries are what the states above were
    // registered into, so clearing them last also stops a torn-down state
    // from being reachable through a stale hook.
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

export type EditorShellState = ReturnType<typeof createEditorShellState>;
