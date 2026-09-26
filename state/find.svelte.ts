// Find & replace state — wraps the FindAndReplace extension storage.
// Owns the find bar's full lifecycle: opening it (panel slot + selection
// seeding + input focus), closing it (clear + refocus), and the search
// surface. The editor instance and the panel state are injected so this
// module stays testable without a DOM or Svelte scheduler.

import { tick } from 'svelte';
import type { Editor } from '@tiptap/core';
import { getViewport } from '../placement';
import { deferDocumentRefocus } from '../panel-focus';
import type { MenuId, PanelState } from './panel.svelte';

/** Commands added by @tiptap/extension-find-and-replace (declared in its d.ts). */
type FindCommands = {
	setSearchTerm: (term: string) => void;
	setReplaceTerm: (term: string) => void;
	setCaseSensitive: (v: boolean) => void;
	setWholeWord: (v: boolean) => void;
	setUseRegex: (v: boolean) => void;
	goToNextResult: () => void;
	goToPreviousResult: () => void;
	replace: () => void;
	replaceAll: () => void;
	clearSearch: () => void;
};

/** Storage shape of the same extension (`editor.storage.findAndReplace`). */
type FindStorage = {
	currentIndex?: number | null;
	results: Array<{ from: number; to: number }>;
	caseSensitive: boolean;
	wholeWord: boolean;
	useRegex: boolean;
};

/** Keystroke debounce for the find input: the extension searches
 * synchronously (`searchDebounceMs: 0`), so without this every keystroke in
 * a large document pays a full-document scan + decoration pass. Programmatic
 * paths (open-seed, toggles, stepping) stay immediate — only typing debounces.
 * Exported (like placement.ts's timing constants) so hosts and tests can pin
 * the contract instead of re-deriving it. */
export const FIND_DEBOUNCE_MS = 150;

/** Selection-seed cap for the find input: a multi-paragraph selection is a
 * navigation accident, not a query — longer selections leave the term alone.
 * Named (like FIND_DEBOUNCE_MS) so hosts and tests pin it, not the literal. */
export const FIND_SEED_MAX_CHARS = 100;

export function createFindState(
	getEditor: () => Editor | null,
	getContainerEl: () => HTMLElement | null | undefined,
	getReadonly: () => boolean,
	getPanel: () => PanelState | null = () => null,
	getHeaderHeight: () => number = () => 0
) {
	let findTerm = $state('');
	let findReplaceTerm = $state('');
	let findReplaceOpen = $state(false);
	let findIndex = $state(0);
	let findTotal = $state(0);
	let findCaseSensitive = $state(false);
	let findWholeWord = $state(false);
	let findRegex = $state(false);
	let findInput = $state<HTMLInputElement | null>(null);

	/** The extension's commands, typed. Returns null when no editor yet. */
	function findCommands(): FindCommands | null {
		const editor = getEditor();
		return editor ? (editor.commands as unknown as FindCommands) : null;
	}

	/** The extension's storage, typed. Returns null when no editor yet. */
	function findStorage(): FindStorage | null {
		const editor = getEditor();
		if (!editor) return null;
		return (
			((editor.storage as unknown as Record<string, unknown>).findAndReplace as
				FindStorage | undefined) ?? null
		);
	}

	function syncFindState() {
		// Hot path: wired to every editor transaction. Skip the storage read
		// when the bar is closed — afterClosed clears the search, so there is
		// nothing to sync. A null panel (tests) never skips.
		const panel = getPanel();
		if (panel && panel.openMenu !== 'find') return;
		const s = findStorage();
		if (!s) return;
		findIndex = s.currentIndex ?? -1;
		findTotal = s.results.length;
		findCaseSensitive = s.caseSensitive;
		findWholeWord = s.wholeWord;
		findRegex = s.useRegex;
	}

	/** Post-command housekeeping shared by every find action: re-read the
	 * extension's storage, then scroll the current match into view. */
	function afterFindCommand() {
		syncFindState();
		scrollToCurrentMatch();
	}

	// Invalid-regex feedback: with regex mode on, a syntactically invalid
	// pattern never reaches the extension (which would throw or match
	// nothing with no explanation) — the bar keeps the previous highlights
	// and shows an inline hint until the pattern parses.
	let findPatternError = $state(false);

	function isInvalidRegex(term = findTerm, useRegex = findRegex): boolean {
		if (!useRegex || !term) return false;
		if (/\(\?<([=!])|\\[1-9]|\\k<|\\C|\\Q|\\E/.test(term)) return true;
		try {
			new RegExp(term);
			return false;
		} catch {
			return true;
		}
	}

	function applyFindTerm() {
		const cmds = findCommands();
		if (!cmds) return;
		if (isInvalidRegex()) {
			findPatternError = true;
			return;
		}
		findPatternError = false;
		try {
			if (findRegex) cmds.setUseRegex(true);
			cmds.setSearchTerm(findTerm);
		} catch {
			// The extension rejected the pattern (defensive: pre-validation
			// above should have caught syntax errors first).
			findPatternError = true;
			return;
		}
		afterFindCommand();
	}

	let findDebounceTimer: ReturnType<typeof setTimeout> | undefined;

	function cancelFindDebounce() {
		if (findDebounceTimer !== undefined) {
			clearTimeout(findDebounceTimer);
			findDebounceTimer = undefined;
		}
	}

	/** Debounced typing path for the find input (see FIND_DEBOUNCE_MS).
	 * Rapid keystrokes collapse into one search; a pending search is dropped
	 * on close/destroy so a torn-down bar never searches into a dead editor. */
	function applyFindTermDebounced() {
		cancelFindDebounce();
		findDebounceTimer = setTimeout(() => {
			findDebounceTimer = undefined;
			applyFindTerm();
		}, FIND_DEBOUNCE_MS);
	}

	function flushFindTerm() {
		if (findDebounceTimer === undefined) return;
		cancelFindDebounce();
		applyFindTerm();
	}

	function setReplaceTerm(term: string) {
		// Symmetric with `findTerm` state: keep the bound input and the
		// extension in sync (FindPanel binds `findReplaceTerm` and calls this
		// on input).
		findReplaceTerm = term;
		findCommands()?.setReplaceTerm(term);
	}

	function toggleFindOption(option: 'case' | 'word' | 'regex') {
		const cmds = findCommands();
		if (!cmds) return;
		if (option === 'regex') {
			cancelFindDebounce();
			const next = !findRegex;
			if (next && isInvalidRegex(findTerm, true)) {
				findPatternError = true;
				return;
			}
			findRegex = next;
			try {
				cmds.setUseRegex(next);
				if (findTerm) cmds.setSearchTerm(findTerm);
			} catch {
				findRegex = !next;
				findPatternError = true;
				return;
			}
			findPatternError = false;
			afterFindCommand();
			return;
		}
		const hadPatternError = findPatternError;
		flushFindTerm();
		if (!hadPatternError && findPatternError) return;
		if (option === 'case') {
			findCaseSensitive = !findCaseSensitive;
			cmds.setCaseSensitive(findCaseSensitive);
		} else {
			findWholeWord = !findWholeWord;
			cmds.setWholeWord(findWholeWord);
		}
		if (hadPatternError) return;
		findPatternError = false;
		afterFindCommand();
	}

	function stepFind(dir: 1 | -1) {
		if (findPatternError) return;
		const cmds = findCommands();
		if (!cmds) return;
		flushFindTerm();
		if (findPatternError) return;
		if (dir === 1) cmds.goToNextResult();
		else cmds.goToPreviousResult();
		afterFindCommand();
	}

	function replaceCurrent() {
		if (findPatternError) return;
		const cmds = findCommands();
		if (!cmds) return;
		flushFindTerm();
		if (findTotal === 0) return;
		cmds.replace();
		afterFindCommand();
	}

	function replaceAll() {
		if (findPatternError) return;
		const cmds = findCommands();
		if (!cmds) return;
		flushFindTerm();
		if (findTotal === 0) return;
		cmds.replaceAll();
		// Same housekeeping as every other find action: re-read storage and
		// scroll the (possibly shifted) current match into view.
		afterFindCommand();
	}

	let scrollRaf: ReturnType<typeof requestAnimationFrame> | undefined;

	function cancelScrollRaf() {
		if (scrollRaf !== undefined) {
			cancelAnimationFrame(scrollRaf);
			scrollRaf = undefined;
		}
	}

	/** Scroll behavior honoring reduced-motion (guarded: no matchMedia in SSR). */
	function scrollBehavior(): ScrollBehavior {
		if (
			typeof window !== 'undefined' &&
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches
		) {
			return 'auto';
		}
		return 'smooth';
	}

	function scrollToCurrentMatch() {
		const containerEl = getContainerEl();
		const editor = getEditor();
		if (!containerEl || !editor) return;
		const s = findStorage();
		if (!s || s.currentIndex == null || s.results.length === 0) return;

		// Decoration-class-free path: source from storage/coords rather than
		// querying the current-result decoration in the DOM (which would couple
		// us to the extension's decoration class names and to a layout flush).
		// coordsAtPos is also stable even while decorations are still flushing.
		cancelScrollRaf();
		scrollRaf = requestAnimationFrame(() => {
			scrollRaf = undefined;
			// Re-read inside the frame: a keystroke between schedule and run
			// must scroll to the new match, not the stale captured one.
			// (No isConnected guard: scrolling a detached node in tests is a
			// harmless no-op, and a detached editor scrolls nowhere visible.)
			const inner = findStorage();
			if (!inner || inner.currentIndex == null || inner.results.length === 0) return;
			const fresh = inner.results[inner.currentIndex as number];
			if (!fresh) return;
			// The frame runs after the command: a keystroke in between can
			// leave `current.from` past the new document end (or the editor
			// destroyed), where coordsAtPos throws — clamp into range and
			// bail on anything still unresolvable instead of rejecting into
			// the rAF callback. The identity check matters as much as the
			// destroyed check: a remount (the load-failure Retry path builds a
			// new Editor) between schedule and run would scroll the OLD
			// instance's document, which is detached and scrolls nowhere.
			if (editor.isDestroyed || getEditor() !== editor) return;
			let top: number;
			let bottom: number;
			try {
				const maxPos = editor.state.doc.content.size;
				const from = Math.max(0, Math.min(fresh.from, maxPos));
				({ top, bottom } = editor.view.coordsAtPos(from));
			} catch {
				return;
			}
			// Single-point highlight is one line; using this thin anchor's
			// midpoint is the same centering an element-rect read would achieve
			// without touching the DOM.
			const mid = top + (bottom - top) / 2;
			const behavior = scrollBehavior();
			if (getReadonly()) {
				// Center the match in the visible area below the sticky chrome
				// (WebLARS passes 112 on edit pages): without the header offset
				// the match centers under NavHeader + form bar. A readonly
				// editor inside a modal/card scroller scrolls its own
				// container instead — the window is the fallback for a
				// page-level (non-scrolling) container.
				const scrollerRect = containerEl.getBoundingClientRect();
				if (containerEl.scrollHeight > containerEl.clientHeight + 1) {
					const scrollerMid = scrollerRect.top + containerEl.clientHeight / 2;
					containerEl.scrollTo({
						top: containerEl.scrollTop + mid - scrollerMid,
						behavior
					});
					return;
				}
				const headerH = Math.max(0, getHeaderHeight() || 0);
				const visibleH = Math.max(0, getViewport().height - headerH);
				window.scrollTo({
					top: Math.max(0, window.scrollY + mid - headerH - visibleH / 2),
					behavior
				});
				return;
			}
			const scrollerRect = containerEl.getBoundingClientRect();
			const scrollerMid = scrollerRect.top + containerEl.clientHeight / 2;
			containerEl.scrollTo({
				top: containerEl.scrollTop + mid - scrollerMid,
				behavior
			});
		});
	}

	function clearSearch() {
		findCommands()?.clearSearch();
	}

	function destroy() {
		cancelScrollRaf();
		cancelFindDebounce();
	}

	// -------------------------------------------------------------------------
	// Bar lifecycle. `panel.openMenu === 'find'` stays the single source of
	// truth for open-ness (the one-slot rule lives in the panel state); the
	// hooks below carry the choreography so every open path — Ctrl/Cmd+F, the
	// toolbar trigger, a host button — behaves identically. Editor.svelte
	// wires them once via panel.setPanelHooks(find.panelHooks).
	// -------------------------------------------------------------------------

	/** Copy the current selection into the find input (whitespace-trimmed,
	 * capped at FIND_SEED_MAX_CHARS). */
	function seedFromSelection() {
		const editor = getEditor();
		if (!editor) return;
		const { from, to, empty } = editor.state.selection;
		if (empty) return;
		const text = editor.state.doc.textBetween(from, to, ' ').trim();
		if (text && text.length <= FIND_SEED_MAX_CHARS) findTerm = text;
	}

	// After ANY open: seed the input from the selection, run the search on
	// it, and focus the input (next tick — the panel only renders after the
	// slot change). Generation-guarded: close → reopen races a stale frame
	// that must not focus after displacement.
	let openEpoch = 0;
	async function afterOpened() {
		const epoch = ++openEpoch;
		seedFromSelection();
		applyFindTerm();
		await tick();
		if (epoch !== openEpoch) return;
		if (getPanel()?.openMenu !== 'find') return;
		findInput?.focus();
	}

	// After ANY close (Escape, ✕, another panel taking the slot): clear the
	// extension's search — otherwise its decorations outlive the bar. Focus
	// returns to the document only on explicit close (slot empty); a
	// displacement to another panel leaves focus for the new panel. The
	// refocus is deferred (see deferDocumentRefocus): an outside pointerdown
	// that closed the bar lets the browser focus the click target first, so
	// the editor never yanks focus off a host control. Counters
	// reset so a reopened bar never flashes stale counts.
	function afterClosed() {
		openEpoch++;
		cancelScrollRaf();
		cancelFindDebounce();
		findPatternError = false;
		clearSearch();
		findIndex = 0;
		findTotal = 0;
		if (getPanel()?.openMenu) return;
		deferDocumentRefocus({
			getEditor,
			getOpenMenu: () => getPanel()?.openMenu ?? null
		});
	}

	// Programmatic open (Ctrl/Cmd+F). Force-open: re-seeds and re-focuses even
	// when already open, unlike the toolbar trigger's toggle. `triggerEl`
	// anchors the panel (the toolbar trigger in edit mode; the wrapper in
	// readonly, which has no trigger).
	function open(triggerEl?: HTMLElement | null) {
		getPanel()?.openMenuForced('find', triggerEl ?? null);
	}

	// Programmatic close (✕ button, Escape inside the inputs). No-op unless
	// find owns the slot; panel.closeMenu fires the hook that cleans up.
	function close() {
		const panel = getPanel();
		if (!panel) {
			afterClosed();
			return;
		}
		if (panel.openMenu === 'find') panel.closeMenu();
	}

	const panelHooks = {
		onOpen: (id: MenuId) => {
			// Fire-and-forget (focus lands after the tick); the catch keeps a
			// torn-down tick from rejecting unhandled.
			if (id === 'find') void afterOpened().catch(() => {});
		},
		onClose: (id: MenuId) => {
			if (id === 'find') afterClosed();
		}
	};

	return {
		get findTerm() {
			return findTerm;
		},
		set findTerm(v: string) {
			findTerm = v;
		},
		get findReplaceTerm() {
			return findReplaceTerm;
		},
		set findReplaceTerm(v: string) {
			findReplaceTerm = v;
		},
		get findReplaceOpen() {
			return findReplaceOpen;
		},
		set findReplaceOpen(v: boolean) {
			findReplaceOpen = v;
		},
		get findIndex() {
			return findIndex;
		},
		get findTotal() {
			return findTotal;
		},
		get findCaseSensitive() {
			return findCaseSensitive;
		},
		get findWholeWord() {
			return findWholeWord;
		},
		get findRegex() {
			return findRegex;
		},
		get findPatternError() {
			return findPatternError;
		},
		get findInput() {
			return findInput;
		},
		set findInput(v: HTMLInputElement | null) {
			findInput = v;
		},
		syncFindState,
		applyFindTerm,
		applyFindTermDebounced,
		flushFindTerm,
		setReplaceTerm,
		toggleFindOption,
		stepFind,
		replaceCurrent,
		replaceAll,
		clearSearch,
		scrollToCurrentMatch,
		destroy,
		open,
		close,
		panelHooks
	};
}

export type FindState = ReturnType<typeof createFindState>;
