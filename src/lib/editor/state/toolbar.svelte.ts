// Toolbar state — active-button styling that tracks the caret.
// Kept in a runes module so it can be tested independently of Editor.svelte.

import type { Editor } from "@tiptap/core";
import type { Component } from "svelte";
import { createLatch } from "./defer";
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Type } from "@lucide/svelte";
import type { FormatId } from "../formats.js";
import { HEADINGS, type BlockTypeKey } from "../headings";
import { liveEditor } from "../panel-focus";

import { focusedChain } from "../menu-dom";
import type { AlignKey, EditorLabels } from "../types";
// Read when it is first needed and kept: at module load it would be the SERVER's platform.
// `userAgentData` first, because `navigator.platform` is deprecated.
let isMacMemo: boolean | null = null;

/**
 * May a platform-specific label be shown yet? Plain, because module state is shared by every editor
 * on the page: a signal here would re-render them all. Each toolbar has a signal of its own, set
 * together with this one.
 */
let platformKnown = false;

/** The page-wide half. A toolbar uses its own `markPlatformReady`, which sets both. */
export function markPlatformKnown(): void {
  isMacMemo = null;
  platformKnown = true;
}
/** For tests that change `navigator`. */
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

/** A shortcut as the user reads it: `⌘B` or `Ctrl+B`. */
export function kbShortcut(
  keys: readonly string[],
  formatter: ShortcutFormatter = defaultShortcutFormatter,
): string {
  return formatter(keys);
}

/**
 * What the buttons show and announce, and what `shortcuts.dom.test.ts` presses. `keys` comes after
 * the platform's modifier. A row belongs here only once the keymap binds it.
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
  FIND: ["F"],
} as const satisfies Record<string, readonly string[]>;

/** A shortcut for `aria-keyshortcuts`: `Meta+b` or `Control+b`. */
export function ariaShortcut(keys: readonly string[]): string {
  const mod = !platformKnown || !isMac() ? "Control" : "Meta";
  const parts = keys.map((k) => (k === "Shift" || k === "Alt" ? k : k.toLowerCase()));
  return [mod, ...parts].join("+");
}

// No `keys`: a row would show and announce a shortcut, and nothing binds one.
type MenuOption<Key> = {
  key: Key;
  label: string;
  icon: Component;
  action: (editor: Editor) => boolean;
};

const PARAGRAPH: MenuOption<BlockTypeKey> = {
  key: "paragraph",
  label: "Paragraph",
  icon: Type as Component,
  action: (e) => focusedChain(e).setParagraph().run(),
};

export const BLOCK_TYPES: readonly MenuOption<BlockTypeKey>[] = [
  PARAGRAPH,
  ...HEADINGS.map(({ key, label, icon, attrs }) => ({
    key,
    label,
    icon: icon as Component,
    action: (e: Editor) => focusedChain(e).toggleHeading(attrs).run(),
  })),
];

const alignOption = (key: AlignKey, label: string, icon: unknown): MenuOption<AlignKey> => ({
  key,
  label,
  icon: icon as Component,
  action: (e) => focusedChain(e).setTextAlign(key).run(),
});

const ALIGN_LEFT = alignOption("left", "Align left", AlignLeft);

export const ALIGN_OPTIONS: readonly MenuOption<AlignKey>[] = [
  ALIGN_LEFT,
  alignOption("center", "Align center", AlignCenter),
  alignOption("right", "Align right", AlignRight),
  alignOption("justify", "Align justify", AlignJustify),
];

// By priority.
const ALIGN_PROBE_ORDER: AlignKey[] = ["justify", "right", "center", "left"];

const BLOCK_TYPE_BY_KEY = new Map(BLOCK_TYPES.map((b) => [b.key, b]));
const ALIGN_BY_KEY = new Map(ALIGN_OPTIONS.map((a) => [a.key, a]));

/**
 * The alignments in effect for the selection. The same question as `editor.isActive({ textAlign })`
 * for each of the four, in one walk of the selection in place of eight, and with tiptap's own rules
 * for coverage. `toolbar.align.dom.test.ts` holds the two together.
 */
function activeAligns(editor: Editor): Set<string> {
  const { from, to, empty } = editor.state.selection;
  // Scratch, read by nothing reactive.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const present = new Set<string>();
  // Built only for a range: a caret, which is every keystroke, does not need it. In an object,
  // because TypeScript would narrow a `let` that only a callback assigns to `null`.
  const coverage: { map: Map<string, number> | null } = { map: null };
  editor.state.doc.nodesBetween(from, to, (node, pos) => {
    // As tiptap does: only blocks.
    if (node.isText || !node.isBlock) return;
    const value = node.attrs.textAlign;
    if (typeof value !== "string" || !value) return;
    present.add(value);
    if (empty) return;
    const length = Math.min(to, pos + node.nodeSize) - Math.max(from, pos);
    coverage.map ??= new Map();
    coverage.map.set(value, (coverage.map.get(value) ?? 0) + length);
  });
  // A caret: any block with the attribute counts. A range: only a value that covers ALL of it.
  if (!coverage.map) return present;
  const total = to - from;
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const active = new Set<string>();
  for (const [value, length] of coverage.map) if (length >= total) active.add(value);
  return active;
}

/** The snapshot shape, named so `$state.raw` and the initial value agree. */
type ToolbarSnapshot = Record<FormatId, boolean> & {
  undo: boolean;
  redo: boolean;
  link: boolean;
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
  blockquote: false,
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

/** The same values? The toolbar is read on every transaction, and most change nothing in it. */
/**
 * From the constant, which the compiler keeps complete. A field missing here would leave its button
 * stale.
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

export function createToolbarState(
  getEditor: () => Editor | null,
  getLabels?: () => EditorLabels | undefined,
) {
  /** An option under the host's name for it. */
  const named = <T extends { key: string; label: string }>(
    option: T,
    names: Partial<Record<T["key"], string>> | undefined,
  ): T => {
    const label = names?.[option.key as T["key"]];
    return label ? { ...option, label } : option;
  };
  // Replaced as a whole, so nothing reads a half-updated toolbar.
  let tb = $state.raw<ToolbarSnapshot>({ ...EMPTY_SNAPSHOT });

  const latch = createLatch();

  // Whether THIS toolbar may show the platform's own keys. See `platformKnown`.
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
    // Without the focus chain, and ONE `can()` for both: building it is the costliest part of a
    // keystroke here.
    const can = editor.can();
    const textStyle = editor.getAttributes("textStyle");
    const hl = editor.getAttributes("highlight");
    const aligns = activeAligns(editor);
    let blockType: BlockTypeKey = "paragraph";
    for (const heading of HEADINGS) {
      if (editor.isActive("heading", heading.attrs)) {
        blockType = heading.key;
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
    const next: ToolbarSnapshot = {
      undo: can.undo(),
      redo: can.redo(),
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      strike: editor.isActive("strike"),
      code: editor.isActive("code"),
      link: editor.isActive("link"),
      blockType,
      blockquote: editor.isActive("blockquote"),
      codeBlock: editor.isActive("codeBlock"),
      bulletList: editor.isActive("bulletList"),
      orderedList: editor.isActive("orderedList"),
      taskList: editor.isActive("taskList"),
      image: editor.isActive("image"),
      color: typeof textStyle.color === "string" && textStyle.color ? textStyle.color : null,
      highlight: typeof hl.color === "string" && hl.color ? hl.color : null,
      align,
    };
    if (!sameToolbarSnapshot(tb, next)) tb = next;
  }

  /** Immediate — for blur/selectionUpdate and tests. */
  function refreshToolbar() {
    if (!latch.guard()) return;
    readToolbar();
  }

  function destroy() {
    latch.close();
    // Back to the state before the mount. The snapshot is what this store reports, and a destroyed
    // editor has no colour and nothing to undo.
    tb = { ...EMPTY_SNAPSHOT };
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
    destroy,
    get currentBlock() {
      const option = BLOCK_TYPE_BY_KEY.get(tb.blockType) ?? PARAGRAPH;
      return named(option, getLabels?.()?.blockTypes);
    },
    get currentAlign() {
      return named(ALIGN_BY_KEY.get(tb.align) ?? ALIGN_LEFT, getLabels?.()?.alignments);
    },
    get blockTypeItems() {
      const names = getLabels?.()?.blockTypes;
      return names ? BLOCK_TYPES.map((option) => named(option, names)) : BLOCK_TYPES;
    },
    get alignItems() {
      const names = getLabels?.()?.alignments;
      return names ? ALIGN_OPTIONS.map((option) => named(option, names)) : ALIGN_OPTIONS;
    },
  };
}

export type ToolbarState = ReturnType<typeof createToolbarState>;
