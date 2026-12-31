// Values that more than one module needs, the upload endpoint among them.

import type { ColorLabelId } from "./types.js";

/** The largest image: checked before the upload, and by the endpoint. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * The longest `EditorProps.changeDebounceMs`: enough for a burst, and a typo in the unit cannot
 * hide unsaved changes for minutes.
 */
export const UPDATE_DEBOUNCE_MAX_MS = 5000;

/** The developer's half of it, for the console. */
export const UPLOAD_NOT_CONFIGURED_HINT =
  "Editor: image upload is not configured — pass uploadUrl or uploadImage.";

/** Image upload status line: how long a transient message stays visible.
 * Lives here (not placement.ts) with the other upload contract values. */
export const IMAGE_STATUS_MS = 5000;

/** Oversized file. A function so the size and the cap cannot drift apart
 * (the message names the cap the guard used). */
export function imageTooLargeMessage(bytes: number, maxBytes = MAX_IMAGE_BYTES): string {
  return oversizeMessage("Image", bytes, maxBytes);
}

/** `bytes` in the largest unit that keeps it at 1 or more, to one decimal. */
function sizeIn(bytes: number, round: (n: number) => number): [value: number, unit: string] {
  const [unit, per] =
    bytes >= 1024 ** 2 ? ["MB", 1024 ** 2] : bytes >= 1024 ? ["KB", 1024] : ["bytes", 1];
  return [round((bytes / per) * 10) / 10, unit];
}

/**
 * The message for a file over its limit. `maxBytes` is passed, so that it names the limit that was
 * applied.
 */
export function oversizeMessage(label: string, bytes: number, maxBytes: number): string {
  // The file rounds up and the cap down, so one byte over never reads as the maximum.
  const [size, unit] = sizeIn(bytes, Math.ceil);
  const [max, maxUnit] = sizeIn(maxBytes, Math.floor);
  const shown = unit === "bytes" ? size : size.toFixed(1);
  return `${label} too large (${shown} ${unit} — maximum ${max} ${maxUnit}).`;
}

/** The most content an import may produce: far beyond a real document, small enough to parse. */
export const MAX_IMPORT_CONTENT_BYTES = 10 * 1024 * 1024;

/** The longest find term compiled as a pattern; a longer one counts as invalid. */
export const MAX_SHAPE_TEST_LENGTH = 2048;

/** The longest selection that fills the find field or the link form: a longer one is no search. */
export const FIND_SEED_MAX_CHARS = 100;

/**
 * Positions allowed per character of that, since a position also counts node edges. It refuses
 * Ctrl+A before `textBetween` walks the document.
 */
export const SEED_POSITIONS_PER_CHAR = 4;

/**
 * The Link extension's default `protocols`, which it does not export. Compare them on every tiptap
 * upgrade: a link with one that is missing here is dropped. Here and not in `safe-link.ts`, so that
 * `link-url.ts` does not load the extension.
 */
export const SAFE_PROTOCOLS = Object.freeze([
  "http",
  "https",
  "ftp",
  "ftps",
  "mailto",
  "tel",
  "callto",
  "sms",
  "cid",
  "xmpp",
] as const);

/**
 * Allowed besides those, so that `file:` links survive an export and import. **Stored only:**
 * `isRenderableHref` refuses to open one.
 */
export const FILE_PROTOCOL = "file";

const SAFE_CSS_COLOR_CHARS = /^[a-zA-Z0-9#(),.%+\-/\s]+$/;
// `var(` too: a document must not read the host page's own properties.
const UNSAFE_CSS_COLOR_FUNCTION = /(?:url|expression|javascript|data|behavior|attr|var)\s*\(/i;

export function isSafeCssColor(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const color = value.trim();
  return (
    color.length > 0 &&
    color.length <= 100 &&
    SAFE_CSS_COLOR_CHARS.test(color) &&
    !UNSAFE_CSS_COLOR_FUNCTION.test(color)
  );
}

/** The palettes: a mid tone for text, readable on light and dark, and a light tint to highlight. */
const HUES = [
  { name: "Red", text: "#ef4444", tint: "#fecaca" },
  // Its tint is a shade darker than the others, for the amber text on it.
  { name: "Orange", text: "#f97316", tint: "#fdba74" },
  { name: "Amber", text: "#f59e0b", tint: "#fde68a" },
  { name: "Yellow", text: "#eab308", tint: "#fef08a" },
  { name: "Green", text: "#22c55e", tint: "#bbf7d0" },
  { name: "Emerald", text: "#10b981", tint: "#a7f3d0" },
  { name: "Teal", text: "#14b8a6", tint: "#99f6e4" },
  { name: "Blue", text: "#3b82f6", tint: "#bfdbfe" },
  { name: "Indigo", text: "#6366f1", tint: "#c7d2fe" },
  { name: "Violet", text: "#8b5cf6", tint: "#ddd6fe" },
  { name: "Purple", text: "#a855f7", tint: "#e9d5ff" },
  { name: "Pink", text: "#ec4899", tint: "#fbcfe8" },
  { name: "Rose", text: "#f43f5e", tint: "#fecdd3" },
  { name: "Gray", text: "#6b7280", tint: "#e5e7eb" },
] as const;

export type Hue = (typeof HUES)[number]["name"];

export const TEXT_COLORS: readonly string[] = Object.freeze(HUES.map((hue) => hue.text));
export const HIGHLIGHT_COLORS: readonly string[] = Object.freeze(HUES.map((hue) => hue.tint));

type SwatchName = { id: ColorLabelId; name: string };
/** What a swatch is called, and its key in `labels.colors`. A colour that is not here shows its code. */
export const SWATCH_NAMES: ReadonlyMap<string, SwatchName> = new Map(
  HUES.flatMap(({ name, text, tint }): [string, SwatchName][] => [
    [text, { id: name.toLowerCase() as Lowercase<Hue>, name }],
    [tint, { id: `light${name}`, name: `Light ${name.toLowerCase()}` }],
  ]),
);

/** For a field with a URL, a pattern or a search term: a phone would write `Https://`. */
export const PLAIN_TEXT_INPUT_ATTRS = Object.freeze({
  autocomplete: "off",
  autocapitalize: "off",
  autocorrect: "off",
  spellcheck: "false",
});

/** The same with spellcheck, for a field with prose: the alt text. */
export const PROSE_INPUT_ATTRS = Object.freeze({
  ...PLAIN_TEXT_INPUT_ATTRS,
  spellcheck: "true",
});

/** The kit's `<Button>` props the editor uses. The `ed-btn*` classes only lay out. */
export const BUTTON_PROPS = Object.freeze({
  /** A form's primary action: `Apply`, `Save`. */
  primary: { variant: "primary", class: "ed-btn" },
  /** A form's secondary action. */
  secondary: { class: "ed-btn" },
  /** A small verb: the status row's, `Undo replace all`, the load-failure `Retry`. */
  compact: { size: "sm", class: "ed-btn" },
  /** The table grid's typed-size submit. */
  compactPrimary: { variant: "primary", size: "sm", class: "ed-btn" },
  /** An icon-only control beside a field (open / remove link). */
  icon: { variant: "icon", class: "ed-btn ed-btn--icon" },
  /** An icon-only toggle inside the find bar. */
  iconGhost: { variant: "ghost", size: "sm", class: "ed-btn ed-btn--icon ed-btn--ghost" },
  /** The find bar's text-shaped replace controls. */
  find: { variant: "default", size: "sm", class: "ed-btn ed-btn--find" },
} as const);

/**
 * The colour panels: the toolbar's, and the bubble's own (`ctx*`), because each button has to know
 * whether its own panel is open. Here, because the menus need the names and have no runes.
 */
export const PALETTE_IDS = Object.freeze([
  "color",
  "highlight",
  "ctxColor",
  "ctxHighlight",
] as const);

/** Palette panels share text/highlight configs under two MenuId aliases each. */
export type PaletteId = (typeof PALETTE_IDS)[number];

/** The bubble's, listed and not guessed from the prefix. */
export const CTX_PALETTE_IDS = Object.freeze([
  "ctxColor",
  "ctxHighlight",
] as const satisfies readonly PaletteId[]);

/** What a palette is called, on its button and on its panel. */
export const PALETTE_LABELS = Object.freeze({
  color: "Text color",
  highlight: "Highlight",
} as const);

export const SWATCH_CLEAR_LABEL = "None";

/**
 * The class of the language menu, which sits on the body, outside the editor. Here, because it is
 * written by a module that loads late and read by one that loads first. `tokens.css` names it too.
 */
export const CODE_LANG_MENU_CLASS = "code-lang-menu";

/** Names the editor that such a menu belongs to. */
export const EDITOR_OWNER_ATTR = "data-ed-editor-owner";

/**
 * The shortcut that `messages.tableBandInstruction` describes. Not in `SHORTCUTS`, whose rows get
 * the platform's modifier.
 */
export const TABLE_BAND_KEYSHORTCUTS = Object.freeze({
  row: "Alt+ArrowUp Alt+ArrowDown",
  column: "Alt+ArrowLeft Alt+ArrowRight",
} as const);

/**
 * The upload row's class, for the component and for the store that looks for the focus in it.
 * `media-queries.test.ts` checks the stylesheet's own spelling.
 */
export const IMAGE_STATUS_ROW_CLASS = "ed-imgstatus";
