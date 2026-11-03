// Shared editor types — split from Editor.svelte so hosts that only need the
// types don't have to import from the component file. They reach consumers
// through the module's barrel (`index.ts`), NOT through `Editor.svelte`: that
// file has no `<script module>` re-export, and its `let { … } = $props()` is
// typed as HostProps (kept structurally in sync — see that type's doc) to avoid
// a circular runtime import.

import type { EditorMenusConfig } from './editor-menus';
import type { UploadProgress, UploadResult } from './upload';

/** Editor API handed to the host via `onReady`. Calls after teardown are silent no-ops. */
export type EditorFns = {
	/** Stored-document JSON (`''` when empty). Same shape as `initialValue`/`setJSON`. */
	getJSON: () => string;
	/** One-way serialization (tiptap markdown): the form's markdown tab is a read-only view. */
	getMarkdown: () => string;
	/** Replace the document; invalid JSON renders an empty doc and surfaces via `onContentError` (never throws).
	 * Empty/whitespace-only input clears to an empty doc silently (the
	 * symmetric inverse of `getJSON() === ''`) — it is not corruption.
	 * The replacement applies with `emitUpdate: false`, so `onUpdate` does
	 * NOT fire for it: a programmatic restore never flips the host's dirty
	 * flag. Undo still returns to the previous document (it is a normal
	 * undoable transaction, just without the update event). */
	setJSON: (json: string) => void;
};

/**
 * The module's own accessible NAMES, as host overrides.
 *
 * These are the strings a screen-reader user navigates the editor's surfaces
 * by — the toolbar's, the two command panels', the link dialog's and the table
 * band's — so they are the ones a host localising the editor must be able to
 * change, and the ones that must differ when a page carries two editors. Every
 * field is optional and falls back to today's English.
 *
 * It is deliberately NOT every user-facing string in the module: field labels,
 * status sentences and error copy still live at their sites. Those need a
 * message-catalogue seam rather than a prop (a half-translated editor with an
 * English error paragraph is worse than none), and this type is the first
 * slice — the surface names — so that two editors on one page can already be
 * told apart. See docs/details/editor-accessibility.md §"Two editors on one page".
 *
 * The boundary is "a string the reader NAVIGATES by": surface names (the
 * bubble's four included) plus the generated control names and role
 * descriptions. Field labels, status sentences and error copy stay on the
 * catalogue side.
 *
 * The GENERATED control names are FUNCTION fields, because they vary per
 * control rather than per surface: a handle needs its index and a size-grid
 * cell needs both dimensions. Every one is optional and defaults to today's
 * English, so a host that passes none renders the same names it always did.
 *
 * **Keep the object — and each function field — IDENTITY-STABLE between
 * renders**, like `menus`: `TableGrid` builds 100 cell names from `tableCell` in
 * one `$derived`, so an inline literal re-runs a hundred host calls per render.
 */
export type EditorLabels = {
	/** The formatting toolbar's `aria-label`. */
	toolbar?: string;
	/** The block-type menu's `aria-label`. */
	blockType?: string;
	/** The alignment menu's `aria-label`. */
	align?: string;
	/** The find/replace dialog's `aria-label`. */
	find?: string;
	/** The table-size panel's `aria-label`. */
	table?: string;
	/** The size grid's `role="group"` label, inside that panel. Separate from
	 * `table`: the dialog and the grid it contains are two names, and the grid's
	 * was the one string in the module a host could not reach. */
	tableSize?: string;
	/** The typed size FORM's name, inside that panel (`labels.tableSizeForm`). */
	tableSizeForm?: string;
	/** The toolbar link form's dialog label. */
	link?: string;
	/** The selection bubble's four surfaces: its action row (`role="toolbar"`),
	 * its link preview, and the two forms it can show — each form's surface name
	 * and its field-group name. The bubble is the module's most-used floating
	 * surface, so it is the one place an untranslatable name is most visible. */
	bubbleActions?: string;
	linkPreview?: string;
	linkForm?: string;
	linkFormGroup?: string;
	imageForm?: string;
	imageFormGroup?: string;
	/** The table band's `role="group"` label. */
	tableControls?: string;
	/** The table band's action bubble label. */
	tableActions?: string;
	/** A row handle's accessible name. Defaults to `Row N actions`. */
	rowHandle?: (index: number) => string;
	/** A column handle's accessible name. Defaults to `Column N actions`. */
	columnHandle?: (index: number) => string;
	/** A table-size cell's accessible name. Defaults to `Insert R by C table`. */
	tableCell?: (rows: number, cols: number) => string;
	/** The typed size form's controls. Default to `Rows` / `Columns` /
	 * `Insert R × C` / `Choose table size`. */
	tableRows?: string;
	tableColumns?: string;
	tableInsert?: (rows: number, cols: number) => string;
	tableSizeHint?: string;
	/** The size grid's pointer strip — the visible twin of `tableCell`'s sentence. */
	tablePreview?: (rows: number, cols: number) => string;
	/** A handle's `aria-roledescription`, the role DESCRIPTION beside its name
	 * (`rowHandle`): without it a translated name is followed by an English role. */
	rowHandleRole?: string;
	columnHandleRole?: string;
};

/** Props of `Editor.svelte`. Kept structurally in sync with its `$props()` destructure.
 *
 * Every field is optional BY CONSTRUCTION: the reverse-direction check
 * (`Editor.svelte#assertPropsCovered`) only bites for names the type DECLARES, so
 * all-optional is what makes the check possible. A required host prop is therefore
 * not expressible here without replacing that mechanism. */
export type HostProps = {
	/**
	 * Read once at mount: the document is set during wiring and later changes
	 * are ignored — drive post-mount updates via `EditorFns.setJSON`.
	 */
	initialValue?: string;
	/**
	 * Read once at mount: the editor instance is created editable or not, and
	 * the Escape/Ctrl+F keydown is bound to document (readonly) vs the
	 * wrapper (edit) at that moment. Flipping the prop afterwards does nothing —
	 * remount with `{#key readonly}` if the mode can change. The shell state
	 * (panel positioning, edit-only event wiring) reads the same mount value,
	 * so a post-mount flip would leave UI and instance out of sync.
	 */
	readonly?: boolean;
	/**
	 * Read once at mount: it becomes the editor surface's `aria-label`, and
	 * `mount-editor.ts#buildEditorOptions` writes `editorProps.attributes` when the
	 * instance is constructed. Changing it afterwards leaves the surface announcing
	 * the `'Rich text editor'` fallback with no error — remount, or write the
	 * attribute on the surface yourself. DEV-warns on a post-mount change.
	 *
	 * An EMPTY string is not "no label": per the accessible-name computation it
	 * contributes nothing AND suppresses the name the content would otherwise
	 * supply, so the mount path treats it as absent and falls back.
	 */
	ariaLabel?: string;
	/**
	 * Read once at mount, like `ariaLabel`: it becomes the surface's
	 * `aria-labelledby`, and when present it wins over `ariaLabel`. DEV-warns on a
	 * post-mount change.
	 */
	ariaLabelledby?: string;
	/**
	 * The editor is wired: hands over the read/write surface for its document.
	 *
	 * **A throw from this handler is CONTAINED**, like every other host callback
	 * in the module (`onUpdate`, `onContentError`, the upload handlers): it is
	 * reported through the module's one logging policy (`onError` in
	 * production, plus the DEV console) and the editor stays mounted. That is
	 * the difference between a host's own coding error and a failed mount — this
	 * callback used to tear the instance down and let the caller report it as
	 * "the editor failed to load", which pointed at the wrong cause and offered
	 * a Retry that could not help.
	 */
	onReady?: (fns: EditorFns) => void;
	/** Fires on every doc-change transaction (not selection-only — wired to
	 * tiptap's `onUpdate`): the markdown serialization itself runs per call
	 * (one full-document pass per keystroke by design), so keep the handler
	 * cheap (flip a dirty flag; defer heavier work). Omit the handler when
	 * you only need the document at submit time — absence skips the
	 * serialization entirely. Presence is read live per transaction (not
	 * snapshotted at mount), so adding a handler from `undefined` later
	 * takes effect without remounting. Does NOT fire for programmatic `setJSON`
	 * restores (those apply with `emitUpdate: false` by design — see
	 * `EditorFns.setJSON`), so the dirty flag only tracks user edits. */
	onUpdate?: (markdown: string) => void;
	/**
	 * Quiet period before `onUpdate` runs, in milliseconds. `0` (default) keeps
	 * the per-frame coalescing the editor already does: at most one full-document
	 * markdown pass per animation frame, which for ordinary typing is one per
	 * keystroke.
	 *
	 * Set it when the handler is expensive (a network autosave) or the document is
	 * large: a burst then costs ONE serialization of the final state instead of
	 * one per frame. Read live per transaction, like `onUpdate` itself, and
	 * clamped to `0 … UPDATE_DEBOUNCE_MAX_MS`. Non-finite and negative values are
	 * treated as `0`.
	 *
	 * A pending debounce is DROPPED on teardown, exactly as a pending frame is
	 * today — the document itself is never at risk (read it from `getJSON()`),
	 * only the callback the host would have received.
	 */
	onUpdateDebounceMs?: number;
	onFindOpen?: (open: boolean) => void;
	/**
	 * The module's non-user-facing failures: the class that DEGRADES SILENTLY AND
	 * FOREVER (a detached anchor, a band command that threw, a host callback that
	 * threw), as opposed to the ones the UI reports itself (the upload status row,
	 * the Retry row, a live-region sentence).
	 *
	 * `message` is the module's own sentence with no prefix (`reportDegradation`
	 * adds the `Editor: ` it logs with), so a host can forward it to its own
	 * sink — a log aggregator, `Sentry.captureException`, a dev overlay — without
	 * re-writing it. `error` is the caught value when there was one.
	 *
	 * WHY IT EXISTS: the seam behind this is DEV-only on the console, by design
	 * (a hot-path failure would log once per keystroke in production). Without a
	 * host channel that policy meant a shipped build had NO breadcrumb for
	 * anything in this class, while the user got only "Action could not be
	 * completed".
	 *
	 * Read LIVE (the installed sink closes over the prop), so adding a handler
	 * after mount takes effect without remounting. A report is delivered to EVERY
	 * mounted editor's handler: the module's failures are raised from functions
	 * with no owner to name, so a single "newest mount owns the channel" slot
	 * either misrouted them or dropped them on unmount. Two editors given the
	 * SAME handler therefore hear one fault twice — share one handler and dedupe
	 * by `message` if that matters. A throw from this handler is swallowed.
	 */
	onError?: (message: string, error?: unknown) => void;
	/** Invalid stored JSON (initialValue or setJSON): the editor renders an
	 * empty document and hands the message here; omit to fall back to a
	 * console.warn breadcrumb. */
	onContentError?: (message: string) => void;
	/** Override image upload (receives uploadUrl via closure if you need it).
	 * Receives the upload-session signal so the built-in fetch aborts on
	 * teardown; custom hosts may ignore it (their late result is still
	 * dropped silently).
	 *
	 * **The returned promise must SETTLE, including after an abort.** Every
	 * built-in wait in this module has a deadline (`UPLOAD_FETCH_TIMEOUT_MS`,
	 * `PICKER_CEILING_MS`); a host's promise cannot get one without inventing a
	 * deadline for work the editor does not own. So a callback that never
	 * settles holds the per-editor upload lease and the status row for the life
	 * of the editor, and every later upload is refused with
	 * `UPLOAD_IN_FLIGHT_MESSAGE`. Honour the signal, settle with
	 * `{ ok: false }` (or reject — a rejection is reported as a failure), and
	 * settle on teardown even if the request outlives it.
	 * See docs/details/editor-upload.md §"The host transport". */
	uploadImage?: (
		file: File,
		signal?: AbortSignal,
		/** The progress channel, when the editor has one to give. Supplying it
		 * is what makes the status row show a real bar; omitting it costs nothing
		 * and the row falls back to indeterminate. Optional and third so every
		 * existing two-argument host still satisfies the type. */
		onProgress?: (p: UploadProgress) => void
	) => Promise<UploadResult>;
	/** Upload endpoint for the default uploader (ignored when `uploadImage` is provided).
	 * When both are absent the editor warns (`UPLOAD_NOT_CONFIGURED_MESSAGE`)
	 * instead of POSTing — there is no portable default.
	 *
	 * The value is the HOST's to validate: it goes straight to the transport.
	 * See docs/details/editor-upload.md. */
	uploadUrl?: string;
	/**
	 * Accessible-name overrides for the module's own surfaces. Read live, like
	 * every other optional prop here, and every field defaults to today's
	 * English — a host that passes none renders byte-identical markup.
	 * See `EditorLabels`.
	 */
	labels?: EditorLabels;
	/** Context-menu config, read live (defaults to global `editorMenus` for
	 * backwards compat). Swapping the object post-mount takes effect without
	 * remounting.
	 *
	 * **Keep the object STABLE between renders.** The action resolver's memo is
	 * keyed on this object's IDENTITY (`memoByMenus` in `editor-menus.ts`), so an
	 * inline literal built per render is a new key every time, and the memo misses
	 * on every keystroke that re-derives a bubble's action row — the exact churn
	 * it exists to remove. Swapping is for a MEANINGFUL change (a feature flag, a
	 * different surface), not for re-serialising the same config. */
	menus?: EditorMenusConfig;
	/** App chrome height for the sticky toolbar offset + readonly find-bar clamp
	 * (default 0 — the portable default). WebLARS passes the stacked sticky
	 * sum: 56 (NavHeader h-14) + 56 (form bar h-14) = 112 on edit pages, 56 on
	 * the view page (NavHeader only).
	 *
	 * LIVE, not mount-only: `Editor.svelte` normalises it as a `$derived`
	 * (`max(0, finite)`), and the shell and the find bar read that through a
	 * getter at placement time — so a post-mount change re-offsets the toolbar
	 * and re-clamps the bar on the next frame. */
	headerHeight?: number;
	/**
	 * Cap for the edit-mode document scroller. `undefined` (default) keeps
	 * the CSS clamp (`100dvh - header - below - 3rem`, see editor.css) so the
	 * page never strands scroll past the docked box. `null` disables the cap
	 * (`max-height: none` — the document grows with the page, for ported
	 * hosts without viewport-docked chrome). A string sets an explicit cap
	 * (any CSS length, e.g. `'60vh'`). Readonly has no scroller and ignores it
	 * (the style stays unset there even when a cap is passed).
	 *
	 * A NUMBER is accepted as pixels, because the alternative is silent: an
	 * inline `max-height: 12` is invalid, the browser drops the declaration, and
	 * the stylesheet's own clamp applies instead — the host gets a cap it did not
	 * ask for with nothing in the console. `placement.ts#resolveContentCap`
	 * normalizes both shapes before they reach the DOM.
	 *
	 * A cap the property cannot use — a non-finite number (`NaN`), a negative
	 * number, a bare `'-12px'` — is treated as `undefined` (the default clamp) and
	 * DEV-warned, rather than emitted: `max-height` is non-negative, and a
	 * negative value also collapses the `min()` floor the same prop feeds, so
	 * emitting it silently removed both limits.
	 */
	contentMaxHeight?: string | number | null;
};
