// The shortcuts of the buttons: what they press, show and announce.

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

/** A shortcut as the user reads it: `⌘B` or `Ctrl+B`. */
export function kbShortcut(keys: readonly string[]): string {
  if (!platformKnown || !isMac()) return "Ctrl+" + keys.join("+");
  return "⌘" + keys.map((k) => (k === "Shift" ? "⇧" : k === "Alt" ? "⌥" : k)).join("");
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
