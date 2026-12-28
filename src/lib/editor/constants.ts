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

/** User-facing message for an editor mounted without uploadUrl/uploadImage.
 * Shared by the component wrapper, the direct uploader and the slash palette
 * so the three paths cannot drift. */
export const UPLOAD_NOT_CONFIGURED_MESSAGE = "Images can't be uploaded here.";
/** The developer's half of it, for the console. */
export const UPLOAD_NOT_CONFIGURED_HINT =
  "Editor: image upload is not configured — pass uploadUrl or uploadImage.";

/** Image upload status line: how long a transient message stays visible.
 * Lives here (not placement.ts) with the other upload contract values. */
export const IMAGE_STATUS_MS = 5000;

/** Single-upload policy message: concurrent inserts race the caret, so a
 * second upload while one is in flight reports instead of overlapping.
 * Shared by the toolbar/paste/drop path (upload state) and the slash
 * palette so the two surfaces cannot drift. */
export const UPLOAD_IN_FLIGHT_MESSAGE = "An image is already uploading — wait for it to finish.";

/** The user pressed Cancel on an in-flight upload.
 *
 * A distinct string from every error, and deliberately: the uploader's own
 * abort path settles `{ aborted: true }` so a teardown stays silent, which means a
 * cancelled upload would otherwise leave the spinner and no explanation at all.
 * It is not phrased as a failure because the user asked for it, and it is not
 * "Upload cancelled." either — that reads as a fault to anyone who pressed
 * Cancel by accident. */
export const UPLOAD_CANCELLED_MESSAGE = "Image upload cancelled.";

/** The link form's inline errors, here for the same reason every other user-facing
 * sentence is: a host localising the editor has to be able to reach them, and a
 * literal inside `LinkForm.svelte` is unreachable. Four distinct outcomes, so
 * four constants — a shared "something went wrong" would have told the user the
 * URL was wrong when the REMOVE had failed. */
export const LINK_SCHEME_BLOCKED_MESSAGE =
  "That URL scheme is blocked — try http(s)://, mailto:, or a relative link.";
export const LINK_URL_REQUIRED_MESSAGE = "Enter a URL for the link.";
export const LINK_APPLY_FAILED_MESSAGE = "The link could not be applied.";
export const LINK_REMOVE_FAILED_MESSAGE = "The link could not be removed.";

/** The alt-text form's write failure. */
export const IMAGE_ALT_SAVE_FAILED_MESSAGE = "The alt text could not be saved.";

/** A command menu with no rows. Announced through the panel family's live
 * region AND rendered as the panel's only content, so one constant feeds both. */
export const MENU_EMPTY_MESSAGE = "No options";

/** The slash popup's menu name, and the ONE empty-state sentence it renders
 * twice (the always-mounted live region and the visible empty row). */
export const SLASH_MENU_LABEL = "Commands";
export const SLASH_EMPTY_MESSAGE = "No matching commands — press Esc to dismiss";

/** The selection bubble's four accessible names — its action row, its link
 * preview, and the two forms it can show. Host-overridable via `EditorLabels`. */
export const BUBBLE_ACTIONS_LABEL = "Editor actions";
export const LINK_PREVIEW_LABEL = "Link preview";
export const LINK_FORM_LABEL = "Edit link";
export const LINK_FORM_GROUP_LABEL = "Link details";
/** The toolbar's link PANEL — not the bubble's Edit form (`LINK_FORM_LABEL`). */
export const LINK_PANEL_LABEL = "Add or edit link";

/** Read by BOTH the toolbar trigger and the panel it opens, so a rename cannot
 * leave the trigger and its dialog disagreeing about their name. */
export const BLOCK_TYPE_LABEL = "Block type";
export const ALIGN_LABEL = "Align text";
export const IMAGE_FORM_LABEL = "Edit image alt text";

/** One HOST-LABEL lookup: the host's override for `id`, else the module default.
 * `??`, not `||` — an override of `''` is a deliberate "no name". The group is
 * read at call time, so a post-mount `labels` swap lands without a remount. */
export function hostLabel<K extends string>(
  group: Partial<Record<K, string>> | undefined,
  defaults: Record<K, string>,
  id: K,
): string {
  // `||`, not `??`: an empty host string names nothing (the defect an empty
  // `aria-label` is), so it falls back to the module default.
  return group?.[id] || defaults[id];
}

/** The link form's control names and placeholders, overridable through
 * `EditorLabels.linkFormControls`. They were literals inside `LinkForm.svelte`,
 * so the one surface a host could NAME (`labels.linkForm`) still had an English
 * body. `openUnavailableTip` is a separate key because WCAG 2.5.3 keeps the
 * reason out of the name; its default is the full shipped sentence. */
export const LINK_FORM_LABELS = Object.freeze({
  textLabel: "Display text",
  textPlaceholder: "Display text",
  urlLabel: "Link URL",
  urlPlaceholder: "Link URL (https://…)",
  cancel: "Cancel",
  apply: "Apply",
  open: "Open link",
  openUnavailableTip: "Open link — unavailable until the URL is valid",
  openCurrent: "Open current link",
  remove: "Remove link",
});

/** The alt-text form's controls and its empty-alt hint, overridable through
 * `EditorLabels.imageFormControls`. The hint is keyed beside the controls
 * because it reaches AT through the field's `aria-describedby`, like a name. */
export const IMAGE_FORM_LABELS = Object.freeze({
  altLabel: "Image alt text",
  altPlaceholder: "Describe the image",
  emptyAltHint:
    "No alt text — a screen reader will skip this image. Leave it empty only if the image is decorative.",
  cancel: "Cancel",
  save: "Save",
});
export const IMAGE_FORM_GROUP_LABEL = "Image alt text";

/** The copy confirmation and its failure, for the ambient live region. The
 * failure is its own sentence rather than `ACTION_FAILED_MESSAGE` because the
 * user asked to copy: "Could not copy" names the verb that did not happen. */
export const COPY_DONE_MESSAGE = "Copied";
export const COPY_FAILED_MESSAGE = "Could not copy";

/** The user-facing line for a dispatched action that DECLINED — a stale table
 * band (`bandCommand(...) === false`), a host action that returned `false`, or
 * a rejected promise. Shared by the bubble and the table band, which are the
 * two surfaces that dispatch the same registry, so one failure cannot be
 * phrased two ways. The DEV-only console breadcrumbs are separate, id-carrying
 * strings (`editor-menus.ts#contextActionFailedMessage`); this one is what the
 * live region says. */
export const ACTION_FAILED_MESSAGE = "Action could not be completed";

/** The live-region confirmation for a COMMITTED table band drag.
 *
 * A success notice, not a diagnostic: a drag's only feedback until now was that
 * the row stopped being where it was, which a screen-reader user cannot see and
 * a pointer user reads as "something moved". The two sentences name the AXIS
 * rather than the indices because `TableHandles`' own handle labels carry them
 * and a second numbering convention in the same surface is the drift this file
 * exists to prevent. */
export function bandMovedMessage(side: "row" | "column"): string {
  return side === "row" ? "Row moved." : "Column moved.";
}

/** The live-region confirmation for a band command that CHANGES the document
 * (a row or column leaving it) — {@link bandMovedMessage}'s counterpart. The
 * band's own menu closes on the same press, so nothing else reports it. */
export const BAND_ACTION_DONE_MESSAGE = "Table updated.";

/** The live-region notice for the band a DRAG is currently over.
 *
 * The mid-gesture counterpart of {@link bandMovedMessage}: the drop preview is a
 * painted div, so a screen-reader user had no way to steer a reorder at all —
 * only to discover afterwards where the band had landed. It names the
 * DESTINATION, not the source (the source is the button they are on), and it is
 * emitted once per band crossed rather than per `pointermove`, so it reads as a
 * position rather than as a stream. */
export function bandDropTargetMessage(side: "row" | "column", index: number): string {
  return `${side === "row" ? "Row" : "Column"} ${index}`;
}

/** The live-region notice for a keyboard band move that hit its EDGE.
 *
 * The pointer gesture cannot reach an edge silently (`dropTargetIndex` clamps
 * inside the table), but `Alt+Arrow` on the first or last band used to return
 * with nothing said at all — indistinguishable from a key that never arrived,
 * and the band preview is a painted div. One sentence, so the answer is the
 * same whichever direction was pressed past the end. */
export function bandEdgeMessage(side: "row" | "column", edge: "start" | "end"): string {
  return `${side === "row" ? "Row" : "Column"} is already ${edge === "start" ? "first" : "last"}.`;
}

/** The find bar's report for a completed replace-all.
 *
 * A builder rather than a literal because the count is the whole message, and the
 * singular case is the one a template string gets wrong: "Replaced 1 matches"
 * beside a button labelled "Replace all" is a grammar error a screen reader
 * user hears and a sighted user reads. `find.svelte.ts` owns the COUNT and this
 * owns the SENTENCE, which is the module's rule for a user-facing string — two
 * copies of one sentence is how a host's UI ends up with two dialects.
 *
 * It reports MATCHES replaced, not edits made, and the distinction is the honest
 * one: `replaceAll` that rewrites text with identical text changes nothing an
 * edit count would see, and a user told "3 replacements" after replacing 38
 * identical matches would be right to distrust the number. */
export function replaceAllMessage(count: number): string {
  return count === 1 ? "Replaced 1 match." : `Replaced ${count} matches.`;
}

/** The two sentences the find bar shows for an unusable pattern. Distinct on
 * purpose: a term past the shape ceiling is never compiled, so calling it
 * invalid was a false claim about input the user can see. */
export const FIND_PATTERN_INVALID_MESSAGE = "That pattern is not a valid regular expression.";
export const FIND_PATTERN_TOO_LONG_MESSAGE =
  "That pattern is too long to use as a regular expression.";

/** Why the replace controls are refused when the mounted editor carries no
 * `setReplaceTerm` command. A host wired without the extension's replace half
 * would otherwise keep the two controls live while Replace inserted the
 * extension's own (invisible) term — a wrong edit rather than a missing one. */
export const FIND_REPLACE_UNAVAILABLE_REASON =
  "Replacing unavailable — this editor has no replace command";

/** Why the match steppers are refused — the sibling of the reason above. */
export const FIND_STEP_INVALID_PATTERN_REASON = "Stepping unavailable until the pattern is valid";
export const FIND_STEP_NO_TERM_REASON = "Stepping unavailable without a search term";

/** The find bar's dialog name — with every other panel default, here rather than
 * inline in the component. */
export const FIND_PANEL_LABEL = "Find and replace";

/** The find bar's CONTROL names and placeholders, overridable per key through
 * `EditorLabels.findControls`. Where the visible word IS the name, one key
 * serves both, so a rename keeps the name containing the label (WCAG 2.5.3);
 * the replace and undo verbs keep a short visible word (`replaceVisible`,
 * `undoVisible`) beside their longer name (`replaceOne`, `undoReplaceAll`). */
export const FIND_CONTROL_LABELS = Object.freeze({
  find: "Find",
  findPlaceholder: "Find…",
  matchCase: "Match case",
  wholeWord: "Whole word",
  wholeWordUnavailable: "Whole word (unavailable with regex)",
  regex: "Use regular expression",
  /** The three option toggles' GROUP name (`FindPanel`'s `.ed-findopts`). */
  findOptions: "Search options",
  previous: "Previous match",
  next: "Next match",
  close: "Close",
  closeName: "Close find and replace",
  toggleReplace: "Toggle replace",
  replaceWith: "Replace with",
  replacePlaceholder: "Replace…",
  replaceOne: "Replace current match",
  replaceAll: "Replace all matches",
  replaceVisible: "Replace",
  replaceAllVisible: "Replace all",
  undoReplaceAll: "Undo replace all",
  undoVisible: "Undo",
  /** The counter's MISS word. The store composes its numbers (`"3/12"`); the
   * word belongs here with the bar's other user-facing text, or a localising
   * host gets a translated counter that says "No results" in English. */
  noResults: "No results",
  /** The counter as it is announced, since "1/3" is read as a fraction or a slash. */
  matchPosition: "{index} of {total}",
});

/** Toolbar picker pressed while the native dialog is still open. The first
 * dialog stays alive (aborting it would swallow the user's selection), so
 * the second press reports instead of silently doing nothing. */
export const PICKER_OPEN_MESSAGE =
  "The image picker is already open — finish the current selection.";

/** Transient success notice after an image insert (announced via the same
 * polite status row as errors, with success styling). */
export const IMAGE_INSERTED_MESSAGE = "Image inserted.";

/** Label while an upload is in flight. The toolbar's Image button, its
 * tooltip, and the slash palette's Image row all name this fact. Spelling
 * the same ternary four times (tip, TipWrap `label`, `aria-label`, the slash
 * popup) is how the surfaces drift — and it is an announced string. */
export const UPLOADING_IMAGE_MESSAGE = "Uploading image…";

/** `aria-label` for the slash palette's Image row while uploading — distinct
 * from `UPLOADING_IMAGE_MESSAGE` so the announced name matches the visible
 * row title ("Image") with the state as the description, rather than replacing
 * the title with a phrase that has no visible counterpart. */
export const UPLOADING_IMAGE_ROW_LABEL = "Image (uploading…)";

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

export const IMAGE_INSERT_FAILED_MESSAGE = "Image could not be inserted.";

/** The status row's progress-bar names. Accessible names are user-facing text: a
 * host that translates the row's buttons through `labels` could not reach these. */
export const IMAGE_PROGRESS_LABEL = "Image upload progress";
export const IMAGE_PROGRESS_INDETERMINATE_LABEL = "Image upload in progress";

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

/** Non-2xx from the upload endpoint. `status` only — the response body is
 * server-controlled and unbounded, and this string lands in a polite live
 * region, so an arbitrary server message must not be concatenated into an
 * a11y announcement. The raw response is the server's own log to keep. */
export function imageUploadHttpMessage(status: number): string {
  return `Image upload failed (HTTP ${status}).`;
}

export const IMAGE_UPLOAD_TIMEOUT_MESSAGE = "Image upload timed out.";
export const IMAGE_UPLOAD_FAILED_MESSAGE = "Image upload failed.";
export const IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE = "Image upload failed: unexpected server response.";

/** The toolbar's disabled reasons: the tip, never the name (WCAG 2.5.3). The find
 * bar's `FIND_STEP_*_REASON` pair is the same channel. */
export const TOOLBAR_UNDO_UNAVAILABLE_REASON = "Nothing to undo.";
export const TOOLBAR_REDO_UNAVAILABLE_REASON = "Nothing to redo.";
export const TOOLBAR_REMOVE_IMAGE_UNAVAILABLE_REASON = "No image selected.";

/** Summary notice after a multi-image paste/drop batch that fully succeeds. */
export function imagesInsertedMessage(count: number): string {
  return `${count} ${count === 1 ? "image" : "images"} inserted.`;
}

/**
 * Summary notice after a multi-image paste/drop batch that PARTLY succeeded —
 * some images were inserted and at least one failed.
 *
 * **A builder here, not a template literal at the call site.** Every other
 * user-facing sentence in the module is a constant or a builder in this file,
 * and the one that was not — a `${inserted} of ${total} images inserted — ${error}`
 * assembled in the upload state — could not be found, overridden or localised
 * by a host, and it spliced a second message into the row.
 */
export function partialImagesInsertedMessage(
  inserted: number,
  total: number,
  error: string,
): string {
  return `${inserted} of ${total} images inserted — ${error}`;
}

/** Rejected non-image file (client MIME check is UX-only; the server sniffs).
 * Named here with the other upload contract values so the picker, the
 * direct uploader and their tests cannot drift. */
export const NON_IMAGE_MESSAGE = "Only image files can be uploaded.";

/** Files that came in one paste or drop with images, and are not images. */
export function skippedFilesMessage(count: number): string {
  return count === 1
    ? "1 other file was skipped — only images can be uploaded."
    : `${count} other files were skipped — only images can be uploaded.`;
}

/** Ends a message shown beside a Retry it is not about. */
export function retryPendingMessage(count: number): string {
  return count === 1
    ? "The earlier image can still be retried."
    : `The ${count} earlier images can still be retried.`;
}

/** Pasted `<img>`s whose source cannot be stored. */
export function droppedImagesMessage(count: number): string {
  return count === 1
    ? "1 pasted image could not be included — add it as a file."
    : `${count} pasted images could not be included — add them as files.`;
}

/** SVG uploads are rejected client-side: inline SVG can carry scripts and
 * the image pipeline serves files without sanitization. */
export const SVG_NOT_SUPPORTED_MESSAGE = "SVG images are not supported.";
export const UNSUPPORTED_IMAGE_MESSAGE = "Only PNG, JPEG, or WebP images are supported.";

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

/** The swatch menu's default accessible name — the palette's own name plus the
 * noun that says what the menu IS.
 *
 * A FUNCTION, and the whole string rather than a suffix constant, because the
 * name and the noun have to be replaced TOGETHER: a host that translated
 * `Text color` and got an English ` options` appended would ship the exact
 * partial translation the name seam exists to prevent. `EditorLabels.paletteGroup`
 * replaces the result outright. */
export function paletteGroupLabel(name: string): string {
  return `${name} options`;
}

/** The palette panel's "no colour" control name — a control NAME (it is both the
 * `aria-label` and the visible text), kept with the palette names it belongs
 * with rather than at the component that happens to render it. */
export const SWATCH_CLEAR_LABEL = "None";

/** A swatch whose colour is NOT in the palette: a NAME, not the raw hex a screen
 * reader spells out. The hex stays inside it to tell two custom swatches apart. */
export function customColorLabel(hex: string): string {
  return `Custom colour (${hex})`;
}

/**
 * The class the code-block language menu's PORTAL carries.
 *
 * **A two-file contract, so it lives in a light module.** The class is
 * written by the lazily-imported, tiptap-backed node view
 * (`code-block-highlight.ts`) and read by the eager barrel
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

/** Fallback accessible names for the table band overlay, kept with the module's
 * other user-facing text so a localising host can find every string it may
 * replace. */
export const TABLE_CONTROLS_LABEL = "Table controls";
export const TABLE_ACTIONS_LABEL = "Table actions";
/** The cell handle (merge/split, on demand): the bubble's name, the handle's name
 * per arm, and the one action's name per arm. The ACTION's label in the registry
 * stays state-independent ("Merge or split cells"); the handle knows which arm
 * the selection supports, so it names it. */
export const CELL_ACTIONS_LABEL = "Cell actions";
export const CELL_HANDLE_LABELS = {
  merge: "Selected cells actions",
  split: "Merged cell actions",
} as const;
export const CELL_ACTION_LABELS = { merge: "Merge cells", split: "Split cell" } as const;
/** The typed-size form's accessible name, beside the other table labels. */
export const TABLE_SIZE_FORM_LABEL = "Insert a table by size";
/** The typed-size form's field labels and its size-agnostic hint. */
export const TABLE_ROWS_LABEL = "Rows";
export const TABLE_COLUMNS_LABEL = "Columns";
export const TABLE_SIZE_HINT = "Choose table size";
/** The size panel's own two defaults — the dialog's name and the grid's
 * `role="group"` name — beside their siblings above. */
export const TABLE_PANEL_LABEL = "Insert table";
export const TABLE_GRID_GROUP_LABEL = "Table size";
/** A size-grid cell's fallback accessible name. A `by` sentence rather than
 * `tableInsertLabel`'s `×`, because it is prose a screen reader speaks. */
export function tableGridCellLabel(rows: number, cols: number): string {
  return `Insert ${rows} by ${cols} table`;
}
/** The submit label (it names the size it inserts) and the pointer-only strip. */
export function tableInsertLabel(rows: number, cols: number): string {
  return `Insert ${rows} × ${cols}`;
}
export function tablePreviewLabel(rows: number, cols: number): string {
  return `Insert ${rows} × ${cols} table`;
}
/** The handles' `aria-roledescription`: what the control IS, which its name
 * (`Row 2 actions`) cannot say. A role description, not a name. */
export const ROW_HANDLE_ROLE = "row handle";
export const COLUMN_HANDLE_ROLE = "column handle";
/** The band's announced instruction: reordering has no discoverable
 * pointer-free equivalent, so the shortcut travels with the group. */
export const TABLE_BAND_INSTRUCTION =
  "Alt+Arrow moves this row or column; Enter opens its actions.";
/** The chord `TABLE_BAND_INSTRUCTION` names, in `aria-keyshortcuts` grammar.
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

/** The mount-failure row's announcement. The visible Retry control beside it is
 * the host's verb, so this is only the sentence. */
export const EDITOR_LOAD_FAILED_MESSAGE = "The editor failed to load.";
/** The load status's always-mounted announcement, the Retry control's visible
 * verb, and the below-the-fold hint. */
export const EDITOR_LOADING_MESSAGE = "Loading editor…";
export const EDITOR_RETRY_LABEL = "Retry";
export const EDITOR_MORE_BELOW_LABEL = "More below";
/** The editing surface's description: Tab is taken inside code blocks and tables. */
export const EDITOR_TAB_EXIT_HINT = "Press Escape, then Tab, to move focus out of the text.";

/** The surface's description of the two shortcuts nothing else announces. */
export const EDITOR_MENU_SHORTCUT_HINT =
  "Press Shift+F10 for actions on the selection, a link or an image.";
export const EDITOR_TABLE_SHORTCUT_HINT = "In a table, press Alt+Shift+T for table actions.";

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

/** The image status row's controls and three Dismiss tips, overridable through
 * `EditorLabels.imageStatusActions`. `retry` reuses {@link EDITOR_RETRY_LABEL}
 * rather than restating the word; the tips are keyed by kind because one word
 * would describe none of the three. */
export const IMAGE_STATUS_LABELS = Object.freeze({
  cancel: "Cancel",
  retry: EDITOR_RETRY_LABEL,
  dismiss: "Dismiss",
  dismissSuccessTip: "Dismiss upload confirmation",
  dismissErrorTip: "Dismiss upload error",
  dismissNoticeTip: "Dismiss upload message",
});

/** The "Looks like Markdown" offer's text, buttons and announcements, overridable
 * through `EditorLabels.markdownOffer`. */
export const MARKDOWN_OFFER_LABELS = Object.freeze({
  message: "Looks like Markdown",
  convert: "Convert",
  dismiss: "Dismiss",
  announcement: "Pasted text looks like Markdown. Press Shift+F10 to convert it.",
  converted: "Converted from Markdown.",
  failed: "The text could not be converted.",
});

/** The formatting toolbar's `aria-label` default, overridable through
 * `EditorLabels.toolbar`.
 *
 * A constant rather than the prop's literal default for the same reason as
 * every sibling (`TABLE_PANEL_LABEL`, `IMAGE_PROGRESS_LABEL`): a host building
 * its own label catalogue can import the string it is replacing, and
 * `EditorLabels.toolbar`'s "falls back to today's English" has a value to name.
 * Two editors on one page still have to override it — the default is one name. */
export const EDITOR_TOOLBAR_LABEL = "Editor toolbar";

/** The formatting toolbar's control names, overridable through
 * `EditorLabels.toolbarActions`. One record, like {@link IMAGE_STATUS_LABELS},
 * so the English defaults have one home instead of twenty literals in the bar. */
export const TOOLBAR_ACTION_LABELS = Object.freeze({
  undo: "Undo",
  redo: "Redo",
  bold: "Bold",
  italic: "Italic",
  strike: "Strikethrough",
  inlineCode: "Inline code",
  textColor: PALETTE_LABELS.color,
  highlight: PALETTE_LABELS.highlight,
  link: "Link",
  blockquote: "Blockquote",
  codeBlock: "Code block",
  bulletList: "Bullet list",
  orderedList: "Numbered list",
  taskList: "Task list",
  insertTable: TABLE_PANEL_LABEL,
  divider: "Divider",
  image: "Image",
  removeImage: "Remove image",
  clearFormatting: "Clear marks and nodes",
  find: "Find & replace",
});

export function rowHandleLabel(index: number): string {
  return `Row ${index} actions`;
}
export function columnHandleLabel(index: number): string {
  return `Column ${index} actions`;
}

/** The URL failed `isRenderableHref`. The link card and the bubble row both say this. */
export const UNSAFE_TARGET_REASON = "Unsafe link — not opened";

/** The action's label cannot follow the selection shape, so the reason does. */
export const MERGE_SPLIT_REASON = "Select several cells to merge, or one merged cell to split.";

/** The text area's name when the host gives none. */
export const EDITOR_SURFACE_LABEL = "Rich text editor";

/** The name of a pressed toolbar button that is not a toggle. */
export function activeControlLabel(label: string): string {
  return `${label} (active)`;
}

export function slashPositionMessage(title: string, index: number, total: number): string {
  return `${title}, ${index} of ${total}`;
}
