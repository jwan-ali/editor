import { createLowlight, common } from 'lowlight';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';
import {
	buildLanguageOptions,
	compareLanguageLabels,
	GROUP_ORDER,
	type GroupedLanguageRow
} from './code-languages';
import { syncPortalTheme } from './menu-dom';
import { handleMenuKeys } from './roving';
import { attachBelowOrFlipAbove, clampLeft, getViewport } from './placement';

// highlight.js grammars — `common` (~35 grammars) ships synchronously with
// the code-block chunk; the few ops-y grammars missing from it are loaded
// lazily so a page without a code block never pays for them. The extra
// grammars register asynchronously; `buildLanguageMenu` reads whichever are
// available at open time, unknown languages still fall back to auto/ plaintext.
//
// Portable note: `lowlight` is a module-singleton — hosts must not
// `register()` grammars directly (use `ensureExtraGrammars()`); the check
// icon carries the `code-lang-ic` class, the chevron is decorative.
export const lowlight = createLowlight(common);

let extrasRegistered = false;
let extrasPromise: Promise<void> | null = null;
/** Lazily load the three ops-y grammars missing from `common`.
 * Fire-and-forget from `createClientExtensions` (never awaited there — awaiting
 * a best-effort chunk blocked first paint on slow/offline networks), so a saved
 * powershell/dockerfile/nginx block renders via the `highlightAuto` fallback
 * until the grammars land. Also called from the language menu open path (a
 * no-op fast path once registered): a document without a code block still never
 * pays for these chunks unless the menu opens. The menu's rows are memoized on
 * the grammar-set key, so late registration recomputes them exactly once (and a
 * first open made before the chunks land simply shows the `common` set, then
 * rebuilds once they arrive). A failed load (offline chunk) resolves silently
 * and retries on the next call instead of rejecting into the caller and pinning
 * the failure. */
export function ensureExtraGrammars(): Promise<void> {
	if (extrasRegistered) return Promise.resolve();
	if (!extrasPromise) {
		extrasPromise = Promise.all([
			import('highlight.js/lib/languages/powershell').then((m) => m.default),
			import('highlight.js/lib/languages/dockerfile').then((m) => m.default),
			import('highlight.js/lib/languages/nginx').then((m) => m.default)
		])
			.then(([powershell, dockerfile, nginx]) => {
				lowlight.register({ powershell, dockerfile, nginx });
				extrasRegistered = true;
			})
			.catch(() => {
				// Offline/stale chunk: drop the cached promise so the next
				// menu open retries; resolve so callers never see a rejection.
				extrasPromise = null;
			});
	}
	return extrasPromise;
}

// DOM-built icons (a strict Trusted-Types CSP blocks `innerHTML` sinks,
// including `template.innerHTML`): both share one builder so the check and
// the chevron cannot drift.
function buildIcon(pathD: string, className?: string): SVGSVGElement {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	if (className) svg.setAttribute('class', className);
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '2');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', pathD);
	svg.append(path);
	return svg;
}

function buildChevron(): SVGSVGElement {
	return buildIcon('m6 9 6 6 6-6');
}

function buildCheck(): SVGSVGElement {
	return buildIcon('M20 6 9 17l-5-5', 'code-lang-ic');
}

// ── Language menu factory ──────────────────────────────────────────────
// Extracted from the addNodeView closure so the menu construction is
// testable in jsdom (the node view itself needs a live editor). The node
// view supplies the current language and the pick/close callbacks; the
// factory owns the DOM: .ed-panel chrome, ed-item-style rows, and the
// shared floating-menu keydown contract.

export type LanguageMenuRow = { value: string; label: string; row: HTMLButtonElement };

export type LanguageMenu = {
	el: HTMLDivElement;
	/** Scroll container (`.code-lang-list`) — the outer `el` never scrolls. */
	listEl: HTMLDivElement;
	rows: LanguageMenuRow[];
	/** Re-mark the row matching `language` (aria-selected + .is-on). */
	syncSelection: (language: string) => void;
	/** Filter input (null in jsdom-less SSR callers that never open the menu). */
	filterInput?: HTMLInputElement | null;
};

/** Shared row-marking for the language menu: toggles .is-on + aria-selected
 * on the row matching `language`, clears the rest. Used by the menu factory
 * and by the node view's open-menu re-sync (which holds the same rows). */
function markSelectedRow(rows: LanguageMenuRow[], language: string): void {
	for (const { value, row } of rows) {
		const on = value === language;
		row.classList.toggle('is-on', on);
		row.setAttribute('aria-selected', on ? 'true' : 'false');
	}
}

// ── Grouped language rows (memoized) ────────────────────────────────
// Build + alphabetize happens once per grammar-set shape, not once per
// menu open. Extra grammars invalidate the memo when lowlight grows.
let groupedRowsMemo: { key: string; rows: GroupedLanguageRow[] } | null = null;

function getGroupedLanguageRows(): GroupedLanguageRow[] {
	const languages = lowlight.listLanguages();
	// Change key: same set → same rows (extras arrive later → recompute once).
	const key = languages.length === 0 ? '' : languages.slice().sort().join('|');
	if (groupedRowsMemo && groupedRowsMemo.key === key) return groupedRowsMemo.rows;
	const options = buildLanguageOptions(languages);
	const byGroup = new Map<string, typeof options>();
	for (const opt of options) {
		const g = opt.group;
		const arr = byGroup.get(g);
		if (arr) arr.push(opt);
		else byGroup.set(g, [opt]);
	}
	for (const arr of byGroup.values()) arr.sort((a, b) => compareLanguageLabels(a.label, b.label));
	const rows: GroupedLanguageRow[] = [];
	for (const group of GROUP_ORDER) {
		const bucket = byGroup.get(group);
		if (!bucket?.length) continue;
		rows.push({ kind: 'header', group });
		for (const { value, label } of bucket) rows.push({ kind: 'item', value, label, group });
	}
	groupedRowsMemo = { key, rows };
	return rows;
}

/** Test seam: clear the grouped-rows memo (e.g. after lowlight.register in tests). */
export function invalidateLanguageMenuMemo(): void {
	groupedRowsMemo = null;
}

export function buildLanguageMenu(opts: {
	currentLanguage: string | null;
	trigger: HTMLButtonElement | null;
	onPick: (language: string) => void;
	/** Escape path — refocuses the trigger (shared floating-menu contract). */
	onClose: () => void;
}): LanguageMenu {
	const el = document.createElement('div');
	el.className = 'ed-panel ed-panel--menu code-lang-menu';
	el.setAttribute('role', 'listbox');
	el.setAttribute('aria-label', 'Code language');
	// Per-instance dark theme: the menu mounts on body (or shadow root),
	// outside the wrap's [data-ed-theme] subtree.
	syncPortalTheme(opts.trigger, el);
	const rows: LanguageMenuRow[] = [];
	const headers: HTMLDivElement[] = [];

	// Typeahead filter: ~40 rows are unscrollable-by-arrow alone. The input
	// sits outside the listbox (a listbox may only contain options) and hides
	// non-matching rows + emptied group headers instead of rebuilding.
	const filterInput = document.createElement('input');
	filterInput.type = 'search';
	filterInput.className = 'code-lang-filter';
	filterInput.placeholder = 'Filter languages…';
	filterInput.setAttribute('aria-label', 'Filter languages');
	filterInput.autocomplete = 'off';
	filterInput.spellcheck = false;
	el.append(filterInput);

	const listEl = document.createElement('div');
	listEl.className = 'code-lang-list';
	listEl.setAttribute('role', 'group');
	listEl.setAttribute('aria-label', 'Languages');
	el.append(listEl);

	// Build the check icon once per menu (not once per row): ~40 rows share
	// the same static SVG, so clone it into each row instead of constructing
	// per row.
	const checkTpl = buildCheck();

	const addRow = (value: string, label: string, group?: string) => {
		const row = document.createElement('button');
		row.type = 'button';
		row.className = 'code-lang-opt';
		row.setAttribute('role', 'option');
		row.setAttribute('tabindex', '-1');
		if (group) row.dataset.group = group;
		row.append(checkTpl.cloneNode(true));
		const lbl = document.createElement('span');
		lbl.className = 'code-lang-opt-lbl';
		lbl.textContent = label;
		row.append(lbl);
		row.addEventListener('click', () => opts.onPick(value));
		listEl.append(row);
		rows.push({ value, label, row });
	};

	addRow('', 'auto');
	for (const item of getGroupedLanguageRows()) {
		if (item.kind === 'header') {
			const header = document.createElement('div');
			header.className = 'code-lang-group';
			header.setAttribute('role', 'presentation');
			header.dataset.group = item.group;
			header.textContent = item.group;
			listEl.append(header);
			headers.push(header);
		} else {
			addRow(item.value, item.label, item.group);
		}
	}
	// Keep the current language pickable even if no grammar matches
	// (e.g. a language removed from the bundle after it was saved).
	const current = opts.currentLanguage ?? '';
	if (current && !rows.some((r) => r.value === current)) {
		addRow(current, current);
	}

	function applyFilter(query: string): void {
		const q = query.trim().toLowerCase();
		if (!q) {
			for (const { row } of rows) row.hidden = false;
			for (const h of headers) h.hidden = false;
			return;
		}
		for (const { value, label, row } of rows) {
			row.hidden = !(label.toLowerCase().includes(q) || value.toLowerCase().includes(q));
		}
		// A group header survives only while at least one of its rows does;
		// the ungrouped `auto` row has no header to maintain.
		for (const h of headers) {
			const group = h.dataset.group ?? '';
			const anyVisible = rows.some((r) => r.row.dataset.group === group && !r.row.hidden);
			h.hidden = !anyVisible;
		}
	}

	filterInput.addEventListener('input', () => applyFilter(filterInput.value));
	filterInput.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') {
			e.preventDefault();
			opts.onClose();
			return;
		}
		if (e.key === 'ArrowDown' || e.key === 'Enter') {
			e.preventDefault();
			const first = rows.find((r) => !r.row.hidden)?.row;
			first?.focus({ preventScroll: true });
		}
	});

	// Shared floating-menu contract: Escape refocuses the trigger, Tab
	// dismisses (browser focus moves on), arrows rove the rows.
	el.addEventListener('keydown', (e) => {
		// Typing in the filter must not rove — its own keydown owns
		// Escape/ArrowDown/Enter above.
		if (e.target === filterInput && e.key !== 'Tab') return;
		handleMenuKeys(e, {
			container: listEl,
			itemSelector: '.code-lang-opt:not([hidden])',
			close: opts.onClose,
			trigger: opts.trigger
		});
	});

	function syncSelection(language: string) {
		markSelectedRow(rows, language);
	}

	return { el, listEl, rows, syncSelection, filterInput };
}

// ── Testable node-view factory ───────────────────────────────────────
// The ProseMirror NodeView kept all its DOM + behaviour inside the
// `addNodeView` closure, which made `update`/`stopEvent`/`destroy`
// untestable without a live tiptap editor. This factory holds the same
// logic but is exported so jsdom tests can drive it with stub editors.

export type CodeBlockViewProps = {
	node: { type: { name: string }; attrs: Record<string, unknown> };
	editor: {
		isEditable: boolean;
		view: { dispatch: (tr: unknown) => void; focus: () => void };
		state: { tr: { setNodeMarkup: (...args: unknown[]) => unknown } };
	};
	getPos: () => number | undefined | null;
};

export type CodeBlockNodeView = {
	dom: HTMLDivElement;
	contentDOM: HTMLElement;
	update: (updatedNode: { type: { name: string }; attrs: Record<string, unknown> }) => boolean;
	destroy: () => void;
	// ViewMutationRecord extends MutationRecord with { type: "selection" };
	// widen to `any` so the view is assignable to tiptap's NodeViewRenderer
	// without leaking ProseMirror types into the editor's public surface.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	ignoreMutation: (mutation: any) => boolean;
	stopEvent: (event: Event) => boolean;
};

export function createCodeBlockNodeView(props: CodeBlockViewProps): CodeBlockNodeView {
	let node = props.node;
	const editor = props.editor;
	const getPos = props.getPos;

	const container = document.createElement('div');
	container.className = 'code-block-node';

	const pre = document.createElement('pre');
	const code = document.createElement('code');
	pre.append(code);
	container.append(pre);

	// Edit-mode language picker. A custom dropdown instead of a native
	// <select>: native popups are OS-drawn and ignore page CSS, so the
	// options could not be styled. Reuses the editor's floating-panel
	// idiom (.ed-panel chrome, ed-item-style rows, group labels) and is
	// appended to document.body so the card's overflow clip cannot cut
	// it off — which is also why .code-lang-menu is a token scope in
	// tokens.css (like .sc-pop for the slash popup).
	let trigger: HTMLButtonElement | null = null;
	let labelEl: HTMLSpanElement | null = null;
	let menu: HTMLDivElement | null = null;
	let menuListEl: HTMLDivElement | null = null;
	let filterInputEl: HTMLInputElement | null = null;
	let open = false;
	let rows: LanguageMenuRow[] = [];

	if (editor.isEditable) {
		trigger = document.createElement('button');
		trigger.type = 'button';
		trigger.className = 'code-lang-btn';
		trigger.setAttribute('aria-haspopup', 'listbox');
		trigger.setAttribute('aria-expanded', 'false');
		labelEl = document.createElement('span');
		labelEl.className = 'code-lang-lbl';
		trigger.append(buildChevron());
		trigger.prepend(labelEl);
		const initialLang = labelForId((node.attrs.language as string) ?? '');
		labelEl.textContent = initialLang;
		trigger.setAttribute('aria-label', `Code language: ${initialLang || 'auto'}`);

		trigger.addEventListener('click', () => (open ? close(true) : openMenu()));
		trigger.addEventListener('keydown', (e) => {
			// stopEvent keeps these away from ProseMirror; without
			// preventDefault, Enter/Space would also fire a native click
			// and immediately toggle the menu back closed.
			if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				openMenu();
			}
		});
		container.append(trigger);
	}

	function labelFor(language: string): string {
		if (!language) return 'auto';
		// Pure map (not menu rows): rows is empty until the first menu opens,
		// which showed the raw grammar id on the trigger before then.
		return rows.find((r) => r.value === language)?.label ?? labelForId(language);
	}

	function labelForId(language: string): string {
		// Memoized rows carry the same labels without rebuilding from
		// `listLanguages()` per node update — fall back to a fresh build only
		// when the memo is empty (SSR/first render).
		const rows = getGroupedLanguageRows();
		const hit = rows.find((r) => r.kind === 'item' && r.value === language);
		if (hit && hit.kind === 'item') return hit.label;
		const options = buildLanguageOptions(lowlight.listLanguages());
		return options.find((o) => o.value === language)?.label ?? language;
	}

	function setLanguage(language: string | null) {
		const pos = getPos();
		if (typeof pos !== 'number') return;
		editor.view.dispatch(
			editor.state.tr.setNodeMarkup(pos, undefined, {
				...node.attrs,
				language: language || null
			})
		);
		editor.view.focus();
	}
	function buildMenu() {
		const m = buildLanguageMenu({
			currentLanguage: (node.attrs.language as string | null) ?? null,
			trigger,
			onPick: (value) => {
				setLanguage(value || null);
				close(false);
			},
			onClose: () => close(true)
		});
		rows = m.rows;
		menuListEl = m.listEl;
		filterInputEl = m.filterInput ?? null;
		return m.el;
	}

	function syncSelection() {
		if (!menu) return;
		markSelectedRow(rows, (node.attrs.language as string) ?? '');
	}
	function positionMenu() {
		if (!menu || !trigger) return;
		const rect = trigger.getBoundingClientRect();
		const width = menu.offsetWidth;
		const height = menu.offsetHeight;
		// Shared viewport math (placement.ts): below at 4px, flip above
		// at the viewport edge; right-aligned, clamped.
		const vp = getViewport();
		const top = attachBelowOrFlipAbove(rect, height, vp.height, 4);
		const left = clampLeft(rect.right - width, width, vp.width);
		menu.style.left = `${left}px`;
		menu.style.top = `${top}px`;
	}

	function menuMountTarget(): HTMLElement | DocumentFragment {
		// Shadow-root-safe mount (same seam as pickImageFile/openInNewTab):
		// inside a shadow host the menu must mount under the trigger's root —
		// document.body would land outside it.
		try {
			const root = trigger?.getRootNode?.() as ShadowRoot | Document | null;
			if (root instanceof ShadowRoot) return root;
			const wrap = trigger?.closest?.('.tiptap-wrap') as HTMLElement | null;
			if (wrap) return wrap;
		} catch {
			// Detached trigger — fall through to the body default.
		}
		return document.body;
	}

	function onDocPointerDown(e: PointerEvent) {
		if (
			menu &&
			!(e.target instanceof Node && menu.contains(e.target)) &&
			!(trigger && e.target instanceof Node && trigger.contains(e.target))
		) {
			close(false);
		}
	}
	function onWindowChange(e: Event) {
		// The menu's own internal scroll (its overflow-y list, e.g. from
		// focusing/arrowing to an out-of-view row) must not move it — only
		// scrolls of the page or other ancestors reposition. Reposition
		// instead of closing (panels/bubbles do the same): scrolling the doc
		// with the picker open no longer dismisses it.
		if (e.target === menu) return;
		if (e.target instanceof Node && menu?.contains(e.target)) return;
		positionMenu();
	}

	function openMenu() {
		if (open || !trigger) return;
		open = true;
		const knownAtOpen = lowlight.listLanguages().length;
		// Late grammars (powershell/dockerfile/nginx) arrive async: rebuild the
		// open menu once so a first open made before the chunks land still
		// lists them, preserving scroll + focus. `ensureExtraGrammars` never
		// rejects (offline resolves silently), so no catch is needed — a
		// failed load simply rebuilds nothing.
		void ensureExtraGrammars().then(() => {
			if (!open || !menu) return;
			if (lowlight.listLanguages().length === knownAtOpen) return;
			// The scroll container is the inner `.code-lang-list`, not the
			// outer panel — preserving the outer's scrollTop was a no-op.
			const scrollTop = menuListEl?.scrollTop ?? 0;
			const focused = (
				menu.contains(document.activeElement) ? document.activeElement : null
			) as HTMLElement | null;
			const focusedValue = rows.find((r) => r.row === focused)?.value;
			const filterValue = filterInputEl?.value ?? '';
			menu.remove();
			menu = buildMenu();
			syncSelection();
			menuMountTarget().append(menu);
			positionMenu();
			if (menuListEl) menuListEl.scrollTop = scrollTop;
			// Preserve the filter across the grammar rebuild.
			if (filterInputEl && filterValue) {
				filterInputEl.value = filterValue;
				filterInputEl.dispatchEvent(new Event('input', { bubbles: true }));
			}
			const refocus =
				(focusedValue ? rows.find((r) => r.value === focusedValue)?.row : null) ??
				rows.find((r) => r.value === ((node.attrs.language as string | null) ?? ''))?.row;
			refocus?.focus({ preventScroll: true });
		});
		menu = buildMenu();
		syncSelection();
		menuMountTarget().append(menu);
		positionMenu();
		trigger.classList.add('is-open');
		trigger.setAttribute('aria-expanded', 'true');
		document.addEventListener('pointerdown', onDocPointerDown, true);
		window.addEventListener('scroll', onWindowChange, true);
		window.addEventListener('resize', onWindowChange);
		// Focus the filter so typing narrows the list immediately; the
		// current row stays marked (.is-on) and ArrowDown jumps to it.
		// Falls back to the row when the filter is unavailable.
		if (filterInputEl) {
			filterInputEl.value = '';
			filterInputEl.focus({ preventScroll: true });
		} else {
			const current = rows.find((r) => r.value === ((node.attrs.language as string | null) ?? ''));
			current?.row.focus({ preventScroll: true });
			if (current && menu) {
				const menuTop = menu.scrollTop;
				const menuBottom = menuTop + menu.clientHeight;
				const rowTop = current.row.offsetTop;
				const rowBottom = rowTop + current.row.offsetHeight;
				if (rowTop < menuTop) menu.scrollTop = rowTop;
				else if (rowBottom > menuBottom) menu.scrollTop = rowBottom - menu.clientHeight;
			}
		}
	}

	function close(refocusTrigger: boolean) {
		if (!open) return;
		open = false;
		menu?.remove();
		menu = null;
		menuListEl = null;
		filterInputEl = null;
		document.removeEventListener('pointerdown', onDocPointerDown, true);
		window.removeEventListener('scroll', onWindowChange, true);
		window.removeEventListener('resize', onWindowChange);
		trigger?.classList.remove('is-open');
		trigger?.setAttribute('aria-expanded', 'false');
		if (refocusTrigger) trigger?.focus();
	}

	return {
		dom: container,
		contentDOM: code,
		update: (updatedNode) => {
			if (updatedNode.type.name !== 'codeBlock') return false;
			node = updatedNode;
			const language = (node.attrs.language as string) ?? '';
			code.className = language ? `language-${language}` : '';
			const label = labelFor(language);
			if (labelEl) labelEl.textContent = label;
			trigger?.setAttribute('aria-label', `Code language: ${label || 'auto'}`);
			if (open) syncSelection();
			return true;
		},
		destroy: () => close(false),
		ignoreMutation: (mutation) => mutation.type === 'attributes',
		stopEvent: (event) =>
			event.target instanceof Node &&
			((trigger !== null && trigger.contains(event.target)) ||
				(menu !== null && menu.contains(event.target)))
	};
}

export const CodeBlockHighlight = CodeBlockLowlight.configure({
	lowlight,
	enableTabIndentation: true,
	tabSize: 4
}).extend({
	// Node view wraps the block in a container so an edit-mode language
	// selector can sit on top of it. The `pre > code` structure is rebuilt
	// here, so the `language-*` class from renderHTML is reapplied manually.
	addNodeView() {
		// Factory's view type is intentionally minimal (testable without a
		// live editor) — cast through unknown to satisfy tiptap's
		// NodeViewRenderer which carries ProseMirror's ViewMutationRecord.
		const renderer = (props: unknown) =>
			createCodeBlockNodeView(props as unknown as CodeBlockViewProps) as unknown as Record<
				string,
				unknown
			>;
		return renderer as unknown as import('@tiptap/core').NodeViewRenderer;
	}
});
