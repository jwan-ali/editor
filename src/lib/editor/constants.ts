// Shared constants for the editor — single source of truth for the values
// that Editor.svelte, slash-command.svelte.ts and the upload endpoint all need.

import { DEV } from "esm-env";

/** Maximum image upload size — also enforced by /api/kb/images, which imports this. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * Ceiling for `EditorProps.changeDebounceMs`.
 *
 * A quiet period protects the host's handler from a burst; it is not a place to
 * park "autosave every 30 seconds". Capping it keeps a unit typo
 * (`changeDebounceMs={1000 * 60}` meant as 600 s, or `60` meant as 60 s) from
 * leaving the host's dirty flag unset for a period nobody reviewed — and the
 * document is never at risk, only the callback.
 */
export const UPDATE_DEBOUNCE_MAX_MS = 5000;

/** The developer's half of it, for the console. */
export const UPLOAD_NOT_CONFIGURED_HINT =
  "Editor: image upload is not configured — pass uploadUrl or uploadImage.";

/** Image upload status line: how long a transient message stays visible.
 * Lives here (not placement.ts) with the other upload contract values. */
export const IMAGE_STATUS_MS = 5000;

/** The slash palette's Image row title.
 *
 * This is PURELY the visible string, and it must not double as the SENTINEL
 * `isImageUploadingRow` matches on. Matching on a display LABEL means any host
 * command that shares the label matches too, and the catalog is a documented
 * extension point: during an upload, a second row titled `Image` renders
 * disabled, is skipped by the keyboard navigation, and refuses to run. So the
 * predicate matches the catalog item by a STRING `id` rather than by title, and
 * this constant is only the label. */
export const IMAGE_COMMAND_TITLE = "Image";

/** The determinate bar's `aria-valuetext`: `aria-valuenow` is a PERCENTAGE, while
 * every sentence beside the bar counts FILES. */
export function imageBatchProgressLabel(done: number, total: number): string {
  return `${done} of ${total} images`;
}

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

/** The `N.N MB — maximum M MB` oversize sentence every import/upload path
 * reports through. A function so the division, the rounding and the em-dash
 * clause cannot drift between the three callers (image, markdown, .docx).
 * `label` is the subject noun; `maxBytes` is passed rather than read so the
 * sentence can never quote a different cap than the guard it sits behind. */
export function oversizeMessage(label: string, bytes: number, maxBytes: number): string {
  // The file rounds up and the cap down, so one byte over never reads as the maximum.
  const [size, unit] = sizeIn(bytes, Math.ceil);
  const [max, maxUnit] = sizeIn(maxBytes, Math.floor);
  const shown = unit === "bytes" ? size : size.toFixed(1);
  return `${label} too large (${shown} ${unit} — maximum ${max} ${maxUnit}).`;
}

/** Cap on the CONTENT an import may produce (the markdown document and the
 * .docx's converted body). 10 MB either way: orders of magnitude beyond a real
 * document, small enough that a pathological input cannot OOM the headless
 * parse. One value because the two import routes quote it in the same
 * oversize sentence. */
export const MAX_IMPORT_CONTENT_BYTES = 10 * 1024 * 1024;

/**
 * The longest find term handed to RE2JS as a pattern (`state/find.svelte.ts#isInvalidRegex`):
 * past it the term counts as invalid rather than being compiled.
 */
export const MAX_SHAPE_TEST_LENGTH = 2048;

/** Selection-seed cap for the find input AND the link form: a multi-paragraph
 * selection is a navigation accident, not a query — longer selections leave the
 * field alone. Declared here rather than in `state/find.svelte.ts` because the
 * link form and the bubble store apply the same ceiling, and neither should
 * import the find store to read a number.
 *
 * Exported (like placement.ts's timing constants) so hosts and tests pin it. */
export const FIND_SEED_MAX_CHARS = 100;

/** ProseMirror positions per seeded character, for the range pre-bound.
 *
 * A seed is capped in CHARACTERS; the range check runs in POSITIONS, and the two
 * are not the same unit — a position counts node boundaries, block separators
 * and marks, so a 100-character selection can easily span 400 positions. Four is
 * generous enough that no real selection of {@link FIND_SEED_MAX_CHARS} is ever
 * rejected, while still refusing `Ctrl+A` on a large document before
 * `textBetween` walks it. */
export const SEED_POSITIONS_PER_CHAR = 4;

/**
 * Mirror of the tiptap Link extension's default `protocols` list — copied
 * by hand because the extension does not export it. Re-check on every tiptap
 * upgrade: if upstream adds a protocol, markdown links using it will be
 * stripped in `safe-link.ts` until this list matches. Lives here (not in
 * `safe-link.ts`) so `link-url.ts` normalization stays aligned without
 * pulling `@tiptap/extension-link` into lightweight consumers — a URL
 * accepted by `normalizeUrl` must never be stripped by `SafeLink`.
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
 * Extra non-executable protocol allowed alongside `SAFE_PROTOCOLS`.
 * Kept out of the upstream-mirrored list on purpose (it is not a tiptap
 * default): `file:` links round-trip through markdown export → import
 * instead of silently losing their mark. `link-url.ts` builds its STORE
 * allowlist from both, so a URL accepted there is never stripped here.
 *
 * **Stored only:** the render/open gate (`isRenderableHref`) refuses it.
 */
export const FILE_PROTOCOL = "file";

const SAFE_CSS_COLOR_CHARS = /^[a-zA-Z0-9#(),.%+\-/\s]+$/;
// `var(` is on the list because it names a CUSTOM PROPERTY: a colour arriving
// from a document would then resolve against the HOST page's own tokens, which
// is a channel out of the editor's theme and into the host's cascade. Hex,
// named colours and the `rgb()`/`hsl()`/`color-mix()` forms are unaffected —
// none of them contains a `var(` token.
const UNSAFE_CSS_COLOR_FUNCTION = /(?:url|expression|javascript|data|behavior|attr|var)\s*\(/i;

export function isSafeCssColor(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const color = value.trim();
  // `!` needs no explicit check: it is not in `SAFE_CSS_COLOR_CHARS`, so a
  // value carrying one (which is what blocks a CSS `!important` override)
  // already fails the allowlist above.
  return (
    color.length > 0 &&
    color.length <= 100 &&
    SAFE_CSS_COLOR_CHARS.test(color) &&
    !UNSAFE_CSS_COLOR_FUNCTION.test(color)
  );
}

/** Text colors — mid tones readable on both light and dark backgrounds. */
export const TEXT_COLORS = [
  "#ef4444",
  "#f97316",
  "#f59e0b",
  "#eab308",
  "#22c55e",
  "#10b981",
  "#14b8a6",
  "#3b82f6",
  "#6366f1",
  "#8b5cf6",
  "#a855f7",
  "#ec4899",
  "#f43f5e",
  "#6b7280",
] as const;

/** Highlight tints — same hue ramp as TEXT_COLORS at lighter lightness. */
export const HIGHLIGHT_COLORS = [
  "#fecaca",
  // One notch darker than the rest of the ramp: this tint is what the amber
  // swatch's own text highlight lights up, so dropping it would leave that
  // text unlit.
  "#fdba74",
  "#fde68a",
  "#fef08a",
  "#bbf7d0",
  "#a7f3d0",
  "#99f6e4",
  "#bfdbfe",
  "#c7d2fe",
  "#ddd6fe",
  "#e9d5ff",
  "#fbcfe8",
  "#fecdd3",
  "#e5e7eb",
] as const;

Object.freeze(TEXT_COLORS);
Object.freeze(HIGHLIGHT_COLORS);

/** Every hex that can appear on a swatch — the union of both palettes. */
type SwatchHex = (typeof TEXT_COLORS)[number] | (typeof HIGHLIGHT_COLORS)[number];

// Same-ramp invariant: both palettes walk the same hues in the same order.
// A swatch addition must touch both arrays; fail fast in DEV if they drift.
if (DEV && TEXT_COLORS.length !== HIGHLIGHT_COLORS.length) {
  console.warn(
    `Editor: TEXT_COLORS (${TEXT_COLORS.length}) and HIGHLIGHT_COLORS (${HIGHLIGHT_COLORS.length}) drifted — keep the ramps in sync.`,
  );
}

/**
 * Accessible names for the swatch hexes above — used as aria-label and
 * tooltip text on the palette buttons (a raw hex reads terribly on screen
 * readers). Keyed by `SwatchHex`, so adding a swatch without naming it is a
 * compile error, not a silent hex in the a11y tree. Hexes arriving from
 * documents that are no longer in the palette fall back to the code in
 * Swatches.svelte.
 */
export const COLOR_NAMES: Record<SwatchHex, string> = Object.freeze({
  "#ef4444": "Red",
  "#f97316": "Orange",
  "#f59e0b": "Amber",
  "#eab308": "Yellow",
  "#22c55e": "Green",
  "#10b981": "Emerald",
  "#14b8a6": "Teal",
  "#3b82f6": "Blue",
  "#6366f1": "Indigo",
  "#8b5cf6": "Violet",
  "#a855f7": "Purple",
  "#ec4899": "Pink",
  "#f43f5e": "Rose",
  "#6b7280": "Gray",
  "#fecaca": "Light red",
  "#fdba74": "Light orange",
  "#fde68a": "Light amber",
  "#fef08a": "Light yellow",
  "#bbf7d0": "Light green",
  "#a7f3d0": "Light emerald",
  "#99f6e4": "Light teal",
  "#bfdbfe": "Light blue",
  "#c7d2fe": "Light indigo",
  "#ddd6fe": "Light violet",
  "#e9d5ff": "Light purple",
  "#fbcfe8": "Light pink",
  "#fecdd3": "Light rose",
  "#e5e7eb": "Light gray",
});

/** The no-autocorrect attribute block for a field whose value is a URL, a
 * regex, or a search term — spread onto the `<input>` rather than written out.
 *
 * One home for the block, because a wider or narrower set still compiles, still
 * renders, and passes every behavioural test — the violation is invisible in the
 * way this module's other fences exist to catch. The one that mattered in
 * practice was `autocapitalize` — a phone keyboard capitalising the first
 * character of a URL, so the link form silently produced `Https://…`.
 *
 * `Object.freeze` because these are spread into markup and a caller mutating
 * one would otherwise leak across every form in the module. */
export const PLAIN_TEXT_INPUT_ATTRS = Object.freeze({
  autocomplete: "off",
  autocapitalize: "off",
  autocorrect: "off",
  spellcheck: "false",
});

/** The same block with spellcheck ON, for a field the user types PROSE into.
 *
 * `ImageForm`'s alt text is the only one: it is a sentence about a picture, not
 * a token, and a red squiggle under it is noise rather than a warning. The
 * autocorrect half still applies — an alt-text autocorrection is still wrong —
 * so this is the plain block with `spellcheck` re-declared, not a fourth
 * spelling of the whole thing. */
export const PROSE_INPUT_ATTRS = Object.freeze({
  ...PLAIN_TEXT_INPUT_ATTRS,
  spellcheck: "true",
});

/**
 * The module's buttons, as `@ja/ui` `<Button>` props: one home, so a control cannot
 * silently opt out of a change made to its siblings. The kit draws them; the
 * `ed-btn*` classes are layout hooks only.
 */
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
 * The palette panels, as ONE tuple, and the single source of the whole palette
 * vocabulary.
 *
 * It lives here because `constants.ts` is the svelte-free, tiptap-free home:
 * `editor-menus.ts` needs the same four names to type a built-in's `palette`, and importing a `.svelte.ts` from there would pull
 * runes into a module that has none.
 *
 * The two halves are named for WHICH surface opens them, and that is the reason
 * the id is not derivable: `color`/`highlight` are the toolbar's panels, and
 * `ctxColor`/`ctxHighlight` are the bubble's, because a bubble must not displace
 * the panel-slot toolbar form.
 *
 * **Frozen like every sibling vocabulary here (`SAFE_PROTOCOLS`, `TEXT_COLORS`,
 * `HIGHLIGHT_COLORS`, `COLOR_NAMES`, the two `*_INPUT_ATTRS` blocks), and for
 * the same reason:** `as const` is compile-time only, and this tuple is read AS
 * DATA by `state/panel.svelte.ts#isPaletteMenu`.
 */
export const PALETTE_IDS = Object.freeze([
  "color",
  "highlight",
  "ctxColor",
  "ctxHighlight",
] as const);

/** Palette panels share text/highlight configs under two MenuId aliases each. */
export type PaletteId = (typeof PALETTE_IDS)[number];

/** The palettes the SELECTION BUBBLE owns. A literal tuple, not a `ctx*` prefix filter over
 * {@link PALETTE_IDS}: a spelling is not a declaration that an id belongs to the bubble, and the
 * filter made any future `ctx*` id bubble-owned by accident. `satisfies` keeps it in the
 * vocabulary, so a renamed or removed id is a compile error rather than an empty predicate. */
export const CTX_PALETTE_IDS = Object.freeze([
  "ctxColor",
  "ctxHighlight",
] as const satisfies readonly PaletteId[]);

/**
 * The two palette NAMES, in one place because three surfaces render the same
 * palette: the toolbar trigger (`Toolbar.svelte`), the bubble's action
 * (`contextMenuRegistry.color` / `.highlight`) and the shell's `PaletteConfig`
 * (which titles the panel). All three spelled the string, so renaming a
 * palette meant finding all three — and the two `ctx*` aliases above mean the
 * same name reaches a FOURTH surface, so the count is not the point; the single
 * source is.
 *
 * The ids are deliberately not keys of this map: `PALETTE_IDS` names the
 * surfaces' slots (`color` vs `ctxColor`), and both render this one name.
 */
export const PALETTE_LABELS = Object.freeze({
  color: "Text color",
  highlight: "Highlight",
} as const);

/** The palette panel's "no colour" control name — a control NAME (it is both the
 * `aria-label` and the visible text), kept with the palette names it belongs
 * with rather than at the component that happens to render it. */
export const SWATCH_CLEAR_LABEL = "None";

/**
 * The class the code-block language menu's PORTAL carries.
 *
 * **A two-file contract, so it lives in a light module.** The class is
 * written by the lazily-imported language menu
 * (`components/CodeLanguageMenu.svelte`) and read by the eager barrel
 * (`mount-editor.ts`, which resolves the menu from a pointer event) — and
 * neither file can import the other: the writer is in a chunk the reader's
 * module does not reach, and the reader is in the eager graph the writer's
 * module must not pull in. So the string lives here, beside `SAFE_PROTOCOLS`
 * and `PALETTE_IDS`, which exist for the same reason.
 *
 * It is ALSO a token scope in `tokens.css` (the menu is portalled to
 * `document.body`, outside the editor's wrapper), so the CSS reads the same
 * spelling.
 */
export const CODE_LANG_MENU_CLASS = "code-lang-menu";

/**
 * The attribute that names the editor a portal belongs to.
 *
 * The same two-file contract as {@link CODE_LANG_MENU_CLASS}: the node view
 * writes it on the menu, the editor's own DOM carries it, and the eager
 * barrel reads it to tell one editor's portal from another's.
 */
export const EDITOR_OWNER_ATTR = "data-ed-editor-owner";

/** The chord `messages.tableBandInstruction` names, in `aria-keyshortcuts` grammar.
 *
 * BESIDE the instruction sentence, so the shortcut a handle announces and the
 * instruction its group announces cannot disagree. It is deliberately not a
 * `SHORTCUTS` row: those prepend the platform modifier, and this chord carries
 * its own (`TableHandles#onHandleKeyDown` tests `altKey` + `arrowAxis`).
 *
 * Two values, because the axis follows the handle's side — a row band moves
 * vertically and a column band horizontally. */
export const TABLE_BAND_KEYSHORTCUTS = Object.freeze({
  row: "Alt+ArrowUp Alt+ArrowDown",
  column: "Alt+ArrowLeft Alt+ArrowRight",
} as const);

/** The status row's ROOT class, shared by the component that renders it and the
 * store that asks "does the row hold focus or the pointer?"
 * (`state/upload.svelte.ts#isStatusFocused`). One spelling, so the state layer
 * stops hard-coding a selector a re-skin could rename out from under it.
 *
 * The `.ed-imgstatus` rules in `editor-chrome.css` are the one literal left,
 * because a stylesheet cannot import from here; `media-queries.test.ts` fences
 * those selectors, so dropping the class fails a test instead of silently
 * disarming the fade guard. */
export const IMAGE_STATUS_ROW_CLASS = "ed-imgstatus";
