// Toolbar state — active-button styling that tracks the caret.
// Kept in a runes module so it can be tested independently of Editor.svelte.

import type { Editor } from "@tiptap/core";
import type { Component } from "svelte";
import { createRafCoalescer } from "./raf-coalesce";
import { createLatch } from "./defer";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Type,
} from "@lucide/svelte";
import { liveEditor } from "../panel-focus";

import { focusedChain } from "../menu-dom";
// Platform sniff, evaluated lazily and memoized per module lifetime (not
// once at module load): shortcut labels render on every rAF-coalesced
// toolbar refresh, and a module-load sniff bakes the SSR host's platform into
// the labels for Mac clients (hydration mismatch). The memoized value avoids
// re-running the regex on every label read; the platform cannot change without
// a page reload, so no invalidation path is needed (tests accept either
// branch). `userAgentData.platform` is preferred (`navigator.platform` is
// deprecated but still the fallback — jsdom and older browsers lack the newer
// API).
let isMacMemo: boolean | null = null;

/**
 * Whether `navigator` is readable YET — i.e. whether a platform-specific label
 * is safe to emit. A PLAIN boolean, deliberately not `$state`.
 *
 * A module-scope `$state` in a library that hosts N editors is a cross-instance
 * write: mounting editor B would invalidate editor A's toolbar, so "ready" would
 * be a property of the PAGE rather than of an instance. `markPlatformKnown` is
 * on the `internals` rewire seam, so a host calling it would flip the labels of
 * every editor on the page mid-hydration — the exact mismatch this flag exists
 * to prevent.
 *
 * The REACTIVE edge is per-instance: `createToolbarState` owns a `$state` of the
 * same name, and its `markPlatformReady` calls this function while setting that
 * edge — one call site, so the two views cannot drift. The value below is what the module-level `kbShortcut` / `ariaShortcut`
 * defaults read — the non-reactive view of a browser-wide fact, which is what it
 * is. `MenuPanel` is the only caller that does not thread an instance formatter,
 * and it is sound: a dropdown panel cannot be OPEN before the editor mounts,
 * because opening one needs a toolbar press or a keyboard shortcut.
 */
let platformKnown = false;
export function isPlatformReady(): boolean {
  return platformKnown;
}
/** The BROWSER-WIDE half: reset the memoized sniff so the next read
 * re-evaluates, and record that `navigator` is readable.
 *
 * On the `internals` seam for a host whose re-skinned toolbar calls `kbShortcut`
 * / `ariaShortcut` directly rather than through a `ToolbarState`. Prefer a
 * store's own `markPlatformReady`, which sets this AND the instance's reactive
 * edge in one call; this alone leaves the instance flag false, so that toolbar
 * keeps rendering the neutral label.
 *
 * NAMED FOR WHAT IT SETS, not for the store's verb, and that is the whole point:
 * this function and `ToolbarState#markPlatformReady` used to share a name while
 * differing in what they marked, so a reader (and a host importing the wrong
 * one) had two ways to spell "the platform is ready" and only one of them was
 * complete.
 *
 * Calling it early is a host contract violation and defeats the hydration gate
 * this flag exists for — but the worst case is wrong labels rather than a
 * page-wide render invalidation. */
export function markPlatformKnown(): void {
  isMacMemo = null;
  platformKnown = true;
}
/** Test seam: drop the memoized platform so a test can re-sniff after
 * mocking `navigator`. Production never calls this (the platform cannot
 * change without a reload). */
export function resetPlatformMemo(): void {
  isMacMemo = null;
  platformKnown = false;
}
function isMac(): boolean {
  if (isMacMemo !== null) return isMacMemo;
  if (typeof navigator === "undefined") {
    isMacMemo = false;
    return false;
  }
  const userAgentData = (navigator as Navigator & { userAgentData?: { platform?: string } })
    .userAgentData;
  isMacMemo = /Mac|iPhone|iPad/.test(userAgentData?.platform ?? navigator.platform ?? "");
  return isMacMemo;
}

function defaultShortcutFormatter(keys: readonly string[]): string {
  if (!platformKnown) return "Ctrl+" + keys.join("+");
  return isMac()
    ? "⌘" + keys.map((k) => (k === "Shift" ? "⇧" : k === "Alt" ? "⌥" : k)).join("")
    : "Ctrl+" + keys.join("+");
}

type ShortcutFormatter = (keys: readonly string[]) => string;

/** Format a shortcut list as a platform-aware label (tooltips, menus).
 * The `formatter` parameter is the override/test seam — the default reads
 * the lazy platform sniff, so repeated calls stay cheap. */
export function kbShortcut(
  keys: readonly string[],
  formatter: ShortcutFormatter = defaultShortcutFormatter,
): string {
  return formatter(keys);
}

/**
 * One row per toolbar shortcut. `shortcuts.dom.test.ts` imports this record rather
 * than retyping it, so the fence presses the SAME binding the button shows:
 * a copy would assert against a literal the test typed, and a rename that moved
 * a row would leave it green while the button announced a stale chord.
 *
 * Both halves of a shortcut — the memoized display label and the
 * `aria-keyshortcuts` value the button announces — derive from the same `keys`
 * array (`toolButton`/`toolDropdown`), so a binding cannot drift from the label
 * shown for it.
 *
 * `keys` lists what comes AFTER the implied platform modifier: `kbShortcut` /
 * `ariaShortcut` prepend ⌘ or Ctrl, so `['Shift', 'S']` means Cmd/Ctrl+Shift+S.
 * `TABLE` is the one row whose chord carries its own modifiers and no platform
 * modifier; `mount-editor.ts`'s handler tests `altKey && shiftKey` and accepts
 * the platform modifier as well, because `ariaShortcut` prepends it regardless.
 * Both spellings therefore work, and `shortcuts.dom.test.ts` derives the bare chord
 * from the row rather than typing it.
 *
 * Do not mirror `BLOCK_TYPES[].keys` here: those rows advertised `Alt+0..4`,
 * which nothing bound, so a row may carry `keys` only once the keymap actually
 * registers it.
 */
export const SHORTCUTS = {
  UNDO: ["Z"],
  REDO: ["Shift", "Z"],
  BOLD: ["B"],
  ITALIC: ["I"],
  STRIKE: ["Shift", "S"],
  CODE: ["E"],
  LINK: ["K"],
  QUOTE: ["Shift", "B"],
  CODE_BLOCK: ["Alt", "C"],
  BULLET: ["Shift", "8"],
  ORDERED: ["Shift", "7"],
  TASK: ["Shift", "9"],
  DIVIDER: ["Alt", "-"],
  TABLE: ["Alt", "Shift", "T"],
  FIND: ["F"],
} as const satisfies Record<string, readonly string[]>;

/**
 * Machine-readable twin of `kbShortcut` for `aria-keyshortcuts`
 * (e.g. `Meta+b`, `Control+Shift+z`): display labels (`⌘B`, `Ctrl+B`) are
 * not valid `aria-keyshortcuts` values. The first entry is the implied
 * modifier (Meta on Apple platforms, Control elsewhere); `Shift`/`Alt`
 * entries pass through, anything else lowercases to the key name.
 */
export function ariaShortcut(keys: readonly string[]): string {
  const mod = !platformKnown || !isMac() ? "Control" : "Meta";
  const parts = keys.map((k) => (k === "Shift" || k === "Alt" ? k : k.toLowerCase()));
  return [mod, ...parts].join("+");
}

// Paragraph + H1–H4 only (not H5/H6): the schema still parses deeper
// headings from imports, but the toolbar treats them as paragraph-active
// (HEADING_PROBES below) rather than growing a six-deep picker. The slash
// palette mirrors this (H1–H4 + paragraph).
//
// NO `keys` here, unlike the toolbar's own `SHORTCUTS` rows. `MenuPanel` renders
// a row's `keys` as BOTH a visible `<kbd>` chip and `aria-keyshortcuts`, so a
// declared `['Alt','0'..'4']` makes all five rows announce a binding the keymap
// never registered (and `Alt+1..9` is the browser's own tab switch on
// Windows/Linux). Advertising is the whole contract: a row may carry `keys` only
// once `mount-editor.ts` / `extensions.ts` actually binds it.
//
// Both are exported for their tests (`toolbar.test.ts` asserts each list's keys
// and labels; `slash-command.dom.test.ts` reads `BLOCK_TYPES` for the palette), and
// for nothing else: `kbShortcut` and `ariaShortcut` from this same module ARE on
// the `internals` seam, so a host rewiring the toolbar can reach those but not
// these lists — which is correct, because a host that re-skins the block-type
// menu wants its OWN entries, not the module's.
export const BLOCK_TYPES = [
  {
    key: "paragraph" as const,
    label: "Paragraph",
    icon: Type as Component,
    action: (e: Editor) => focusedChain(e).setParagraph().run(),
  },
  {
    key: "heading1" as const,
    label: "Heading 1",
    icon: Heading1 as Component,
    action: (e: Editor) => focusedChain(e).toggleHeading({ level: 1 }).run(),
  },
  {
    key: "heading2" as const,
    label: "Heading 2",
    icon: Heading2 as Component,
    action: (e: Editor) => focusedChain(e).toggleHeading({ level: 2 }).run(),
  },
  {
    key: "heading3" as const,
    label: "Heading 3",
    icon: Heading3 as Component,
    action: (e: Editor) => focusedChain(e).toggleHeading({ level: 3 }).run(),
  },
  {
    key: "heading4" as const,
    label: "Heading 4",
    icon: Heading4 as Component,
    action: (e: Editor) => focusedChain(e).toggleHeading({ level: 4 }).run(),
  },
] as const;

export const ALIGN_OPTIONS = [
  {
    key: "left" as const,
    label: "Align left",
    icon: AlignLeft as Component,
    action: (e: Editor) => focusedChain(e).setTextAlign("left").run(),
  },
  {
    key: "center" as const,
    label: "Align center",
    icon: AlignCenter as Component,
    action: (e: Editor) => focusedChain(e).setTextAlign("center").run(),
  },
  {
    key: "right" as const,
    label: "Align right",
    icon: AlignRight as Component,
    action: (e: Editor) => focusedChain(e).setTextAlign("right").run(),
  },
  {
    key: "justify" as const,
    label: "Align justify",
    icon: AlignJustify as Component,
    action: (e: Editor) => focusedChain(e).setTextAlign("justify").run(),
  },
] as const;

type BlockTypeKey = (typeof BLOCK_TYPES)[number]["key"];
type AlignKey = (typeof ALIGN_OPTIONS)[number]["key"];

// Heading level probes for readToolbar — invariant, hoisted out of the
// rAF-coalesced refresh path.
//
// The `isActive` ARGUMENT is part of the table, not built per probe: a
// `[key, level]` table with `readToolbar` doing `editor.isActive('heading', { level })`
// hoists the table and leaves the object literal per probe — up to four
// allocations on every keystroke, in the module's hottest loop. A hoisted table
// whose rows allocate on read has moved the allocation, not removed it.
const HEADING_PROBES = [
  { key: "heading1", args: { level: 1 } },
  { key: "heading2", args: { level: 2 } },
  { key: "heading3", args: { level: 3 } },
  { key: "heading4", args: { level: 4 } },
] as const;

// Align probe order (justify → left): hoisted so the per-frame refresh does
// not allocate. Only consulted for MEMBERSHIP in the set `activeAligns`
// collects, so the order is a priority, not a search.
const ALIGN_PROBE_ORDER: AlignKey[] = ["justify", "right", "center", "left"];

// Key → entry lookups for the two reactive getters that ran a linear scan per
// caret move. Module-level, so they are built once per app rather than once per
// editor mount.
const BLOCK_TYPE_BY_KEY = new Map(BLOCK_TYPES.map((b) => [b.key, b]));
const ALIGN_BY_KEY = new Map(ALIGN_OPTIONS.map((a) => [a.key, a]));

/**
 * The `textAlign` values that are *in effect* for the current selection, or
 * null when none is — which the caller reads as the `left` default.
 *
 * **This replaces four `editor.isActive({ textAlign })` calls, and it is
 * deliberately the same question.** * `isActive(state, { textAlign: a })` with a
 * truthy-but-unknown name falls through to `isNodeActive(state, null, { textAlign:
 * a }) || isMarkActive(state, null, { textAlign: a })`, so each of the four
 * candidates cost two full `nodesBetween` walks over the selection — eight for
 * one question, and 1.06 ms of a 3.14 ms `readToolbar` on a whole-document
 * selection (measured, same editor both sides). The mark half is provably dead
 * weight: `type` is null there, so it keeps every mark range and then requires
 * `objectIncludes(mark.attrs, { textAlign })` — and `TextAlign` is configured for
 * `['heading', 'paragraph']`, two NODE types, so no mark in the schema declares
 * the attribute. `toolbar.align.dom.test.ts` pins that schema invariant alongside the
 * behavioural equivalence against `editor.isActive`, so if a future extension
 * ever adds a `textAlign` mark the test says so instead of this quietly
 * changing an answer.
 *
 * The node half is reproduced verbatim: the same `range >= to - from` coverage
 * rule, the same `empty`-selection short-circuit, the same
 * `Math.max(from, pos)` / `Math.min(to, pos + node.nodeSize)` arithmetic, and
 * tiptap's own non-block guard (see the body).
 */
function activeAligns(editor: Editor): Set<string> {
  const { from, to, empty } = editor.state.selection;
  // A PLAIN `Set`/`Map`, deliberately not Svelte's reactive collections (hence
  // the disable) — the same reasoning as `panel.svelte.ts`'s `triggerEls`. These
  // are function-local scratch state, built and discarded inside one call: they
  // are read by no template, no `$derived` and no effect, so a `SvelteMap`
  // would build sources and fire version notifications into a void. `readToolbar`
  // writes `tb.align` explicitly, which is what the template reacts to.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const present = new Set<string>();
  // LAZY, and that is the point: every collapsed-caret keystroke — which is
  // every keystroke, since that is what a caret is — took the `empty` path,
  // built this `Map`, filled it in, and returned `present` without ever
  // reading it. Allocating it inside the walk keeps ONE traversal (a second
  // `nodesBetween` for the caret case would duplicate the guard above and
  // create two spellings of the same filter) while dropping the second
  // container from the hot path.
  //
  // The HOLDER, not the map: TypeScript narrows a `let` assigned only inside
  // the `nodesBetween` callback to `null` at the read, because a closure
  // assignment is not part of its control-flow graph — so a bare
  // `let covered: Map | null` made `for (const … of covered)` after the
  // `if (!covered) return` a `never`. Property reads are not narrowed the same
  // way, and one object literal costs nothing next to the `Map` it defers.
  const coverage: { map: Map<string, number> | null } = { map: null };
  editor.state.doc.nodesBetween(from, to, (node, pos) => {
    // `!node.isText` AND `node.isBlock`. The node half of the equivalence is
    // "reproduced verbatim" above, and verbatim includes tiptap's own
    // `if (!type && !node.isBlock) return` — the mark branch is keyed on a
    // null type, so it never took that guard, but the NODE branch reads
    // straight off `node.attrs` for any non-text node. Skipping only text
    // nodes therefore admits a non-BLOCK node carrying `textAlign`, which
    // `isNodeActive` would not, and the two would disagree.
    //
    // The second clause is currently unreachable: `TextAlign` is configured
    // for `['heading', 'paragraph']` and both are blocks, and
    // `toolbar.align.dom.test.ts` pins the mark half of that premise. It is
    // cheap, and it makes the reproduction claim true rather than
    // approximately true.
    if (node.isText || !node.isBlock) return;
    const value = node.attrs.textAlign;
    if (typeof value !== "string" || !value) return;
    present.add(value);
    if (empty) return;
    const length = Math.min(to, pos + node.nodeSize) - Math.max(from, pos);
    coverage.map ??= new Map();
    coverage.map.set(value, (coverage.map.get(value) ?? 0) + length);
  });
  // A collapsed caret: any node carrying the attribute is "active" (tiptap's
  // `!!matchedNodeRanges.length`). A range: only a value covering ALL of it.
  // `covered` is null on the caret path, which is how that first answer is
  // reached — there is no separate `if (empty)` to keep in step with the
  // walk's own.
  if (!coverage.map) return present;
  const total = to - from;
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const active = new Set<string>();
  for (const [value, length] of coverage.map) if (length >= total) active.add(value);
  return active;
}

/** The snapshot shape, named so `$state.raw` and the initial value agree. */
type ToolbarSnapshot = {
  undo: boolean;
  redo: boolean;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  link: boolean;
  quote: boolean;
  codeBlock: boolean;
  bulletList: boolean;
  orderedList: boolean;
  taskList: boolean;
  image: boolean;
  color: string | null;
  highlight: string | null;
  blockType: BlockTypeKey;
  align: AlignKey;
};

/** The pre-mount snapshot every probe starts from. */
const EMPTY_SNAPSHOT: ToolbarSnapshot = {
  undo: false,
  redo: false,
  bold: false,
  italic: false,
  strike: false,
  code: false,
  link: false,
  quote: false,
  codeBlock: false,
  bulletList: false,
  orderedList: false,
  taskList: false,
  image: false,
  color: null,
  highlight: null,
  blockType: "paragraph",
  align: "left",
};

/**
 * Whether two snapshots are the same ANSWER, field for field.
 *
 * `tb` is `$state.raw`, so a replacement invalidates every reader even when all
 * seventeen values are identical — and `readToolbar` runs on every coalesced
 * transaction, including metadata-only dispatches, selection moves and the find
 * bar's own scroll transaction, where nothing about the toolbar changed. The
 * compare is the same discipline the module's other hot writes keep
 * (`setPreview`'s field compare, `movedTo`'s epsilon, `createCopyFlash`'s key):
 * read once, write only on a difference. It costs seventeen comparisons against
 * the listener invalidations it avoids.
 */
/**
 * The snapshot's fields, read off the constant that already has to list every
 * one of them.
 *
 * `EMPTY_SNAPSHOT` is typed `ToolbarSnapshot`, so a field the type gains and the
 * constant lacks is a compile error — which makes the constant exhaustive, and
 * therefore a sound field list. The hand-written seventeen-way `&&` chain this
 * replaces was a THIRD list: a field added to the type and the `readToolbar`
 * literal but not to the compare compiled, ran, and left that one button
 * permanently stale — which is precisely the failure the compare exists to
 * prevent, arriving through the compare itself.
 */
const SNAPSHOT_FIELDS = Object.keys(EMPTY_SNAPSHOT) as readonly (keyof ToolbarSnapshot)[];

function sameToolbarSnapshot(a: ToolbarSnapshot, b: ToolbarSnapshot): boolean {
  // A `for` loop rather than `.every`: no closure allocated per call on the
  // module's hottest write, and the field list is resolved once at module load.
  for (const field of SNAPSHOT_FIELDS) {
    if (a[field] !== b[field]) return false;
  }
  return true;
}

export function createToolbarState(getEditor: () => Editor | null) {
  // `$state.raw`: the snapshot is only ever REPLACED wholesale by `readToolbar`
  // and never mutated field-wise — the module's own rule, and the write path
  // is the hottest in the module. One replacement also makes the SNAPSHOT
  // atomic in a way field writes are not: nothing can read a half-updated
  // toolbar.
  let tb = $state.raw<ToolbarSnapshot>({ ...EMPTY_SNAPSHOT });

  // Declared here rather than beside the refresh helpers below, because
  // `markPlatformReady` reads the latch and a TDZ-looking reference above its
  // own declaration reads as one — the same reason
  // `context-menu.svelte.ts` puts its latch next to the module state.
  const latch = createLatch();
  const coalescer = createRafCoalescer();

  // The PER-INSTANCE half of the platform gate. The reactive edge that decides
  // when `Toolbar.svelte` may show `⌘` instead of `Ctrl+` belongs to one editor,
  // so it is one editor's `$state`: a module-scope flag would make mounting a
  // second editor invalidate the first one's toolbar, and `markPlatformKnown` —
  // which is on the `internals` seam — would flip every editor on the page.
  //
  // Set in ONE function together with the module-level browser-wide flag, so the
  // two views of "is the platform knowable yet" are written from a single call.
  // The latch refuses the INSTANCE half only — `markPlatformKnown` belongs to
  // every editor on the page, so one destroyed toolbar must not veto what the
  // others still need — and what is left is the benign asymmetry the SSR path
  // already has by design: the module flag known, this instance not mounted.
  let platformReady = $state(false);
  function markPlatformReady(): void {
    markPlatformKnown();
    if (!latch.guard()) return;
    platformReady = true;
  }

  function readToolbar() {
    // A trailing transaction/rAF between editor destroy and shell destroy
    // must not probe a dead view (same guard as refreshContextMenu).
    const editor = liveEditor(getEditor());
    if (!editor) return;
    // Direct probes (no focus chain): the full can().chain().focus() machinery
    // ran on every keystroke's refresh for the same answer.
    //
    // ONE `can()` for both, not one each. `CommandManager.createCan()`
    // rebuilds the whole chainable command table per call — a fresh
    // transaction, a `createChainableState`, then a map + `Object.fromEntries`
    // + a spread over every registered command. Two calls per keystroke
    // measured 53.5 us against 20.7 us for one reused instance. The chain is
    // stateless with respect to the undo/redo probes, so reuse is the same
    // answer; `toolbar.align.dom.test.ts` pins that there is exactly one call.
    const can = editor.can();
    const textStyle = editor.getAttributes("textStyle");
    const hl = editor.getAttributes("highlight");
    const aligns = activeAligns(editor);
    let blockType: BlockTypeKey = "paragraph";
    for (const probe of HEADING_PROBES) {
      if (editor.isActive("heading", probe.args)) {
        blockType = probe.key;
        break;
      }
    }
    let align: AlignKey = "left";
    for (const candidate of ALIGN_PROBE_ORDER) {
      if (aligns.has(candidate)) {
        align = candidate;
        break;
      }
    }
    // ONE replacement, not seventeen assignments. The `getAttributes` pair
    // and the align probe are read ABOVE it rather than in the middle of the
    // assignments they interrupt: reads before writes, the ordering
    // `panel.svelte.ts` calls out by name for its own layout batch.
    //
    // Every one of the seventeen fields is set by the literal below, so
    // there is no spread here: `{ ...EMPTY_SNAPSHOT }` (or `{ ...tb }`)
    // allocated an object and read seventeen proxied values to produce
    // seventeen values that were about to be discarded — on the module's
    // hottest write. The literal IS the snapshot; `EMPTY_SNAPSHOT` is the
    // pre-mount value, and `destroy()`'s `{ ...EMPTY_SNAPSHOT }` is the
    // copy that avoids aliasing the constant.
    const next: ToolbarSnapshot = {
      undo: can.undo(),
      redo: can.redo(),
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      strike: editor.isActive("strike"),
      code: editor.isActive("code"),
      link: editor.isActive("link"),
      blockType,
      quote: editor.isActive("blockquote"),
      codeBlock: editor.isActive("codeBlock"),
      bulletList: editor.isActive("bulletList"),
      orderedList: editor.isActive("orderedList"),
      taskList: editor.isActive("taskList"),
      image: editor.isActive("image"),
      color: typeof textStyle.color === "string" && textStyle.color ? textStyle.color : null,
      highlight: typeof hl.color === "string" && hl.color ? hl.color : null,
      align,
    };
    // The WRITE is the guarded half: an identical snapshot new object would
    // invalidate every template reader for no change. See
    // `sameToolbarSnapshot`.
    if (!sameToolbarSnapshot(tb, next)) tb = next;

    // The two `getAttributes` reads stay as they are: they resolve a MARK
    // across the range, and cost ~0.2 us for the pair even on a
    // whole-document selection. The mark probes stay too — they carry
    // tiptap's `range >= selectionRange` coverage semantics, and cost ~0.6 us
    // each on the collapsed-caret case that every keystroke actually is.
    // Measured, same editor both sides: collapsed caret 99 → 60 us,
    // whole-document selection 3.14 ms → 1.55 ms.
  }

  /** Immediate — for blur/selectionUpdate and tests. */
  function refreshToolbar() {
    if (!latch.guard()) return;
    readToolbar();
  }

  /** Coalesced to next frame — the rewiring seam for a host that wires the
   * per-keystroke read itself. NO production caller: `mount-editor.ts`
   * coalesces `transaction`/`selectionUpdate` through its own shared
   * `scheduleUiRefresh`, which calls the IMMEDIATE `refreshToolbar` so the
   * toolbar read and the bubble read land in the same frame. This exists for
   * the host that replaces the shell, and it is pinned as a name by
   * `surface.dom.test.ts`.
   * No latch check inside: `coalescer.destroy()` both cancels the pending
   * frame and latches, so the body cannot run after teardown. The store's own
   * latch still guards the immediate `refreshToolbar` above. */
  function refreshToolbarDeferred() {
    coalescer.schedule(readToolbar);
  }

  function destroy() {
    latch.close();
    coalescer.destroy();
    // The reported snapshot goes back to the pre-mount shape, and this store is
    // the one in the family that NEEDS the line: `tb` IS this store's output —
    // the seventeen fields `Toolbar.svelte` renders and
    // `state/shell.svelte.ts` reads (`current: () => toolbar.tb.color` is what
    // marks the palette's active swatch). The latch closed FIRST, so no
    // refresh can ever republish it, and without this the last live read
    // stayed frozen for the life of the store: a destroyed shell still
    // reported a colour as current, still reported undo as available, and
    // still reported the caret's block type.
    //
    // The siblings that need no equivalent are the ones whose reported state is
    // already empty when nothing can write it again (`panel`, `hover`,
    // `copy-flash`), not a family-wide exemption — `find.svelte.ts`,
    // `upload.svelte.ts` and `context-menu.svelte.ts` all release theirs.
    tb = { ...EMPTY_SNAPSHOT };
    // `platformReady` for the same reason: it answers "has THIS store's
    // toolbar mounted", and there is no toolbar left. Leaving it `true` is the
    // frozen-read bug with a boolean instead of seventeen fields.
    platformReady = false;
  }

  return {
    get tb() {
      return tb;
    },
    get platformReady() {
      return platformReady;
    },
    markPlatformReady,
    refreshToolbar,
    refreshToolbarDeferred,
    destroy,
    get currentBlock() {
      // The Map, not `BLOCK_TYPES.find(...)`: this getter is read by the
      // template on every caret move, so a linear scan of five entries ran
      // per keystroke per read site. A lookup table next to the array it
      // indexes, built once at module load.
      return BLOCK_TYPE_BY_KEY.get(tb.blockType) ?? BLOCK_TYPES[0];
    },
    get currentAlign() {
      return ALIGN_BY_KEY.get(tb.align) ?? ALIGN_OPTIONS[0];
    },
    get blockTypeItems() {
      return BLOCK_TYPES;
    },
    get alignItems() {
      return ALIGN_OPTIONS;
    },
  };
}

export type ToolbarState = ReturnType<typeof createToolbarState>;
