/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { createFindState } from './find.svelte';
import { createPanelState } from './panel.svelte';

function mockEditor(storage?: Record<string, unknown>, cmds: Record<string, unknown> = {}) {
	return {
		storage: { findAndReplace: storage },
		commands: cmds,
		// scrollToCurrentMatch reads coords from the view (never the DOM);
		// jsdom has no layout, so any finite pair works.
		view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) }
	} as unknown as import('@tiptap/core').Editor;
}

/** Scroll container with a no-op scrollTo — jsdom has no layout engine. */
function makeContainer(): HTMLElement {
	const el = document.createElement('div');
	(el as unknown as { scrollTo: () => void }).scrollTo = () => {};
	return el;
}

describe('find state', () => {
	it('syncFindState reads extension storage', () => {
		const ed = mockEditor({
			currentIndex: 2,
			results: [1, 2, 3],
			caseSensitive: true,
			wholeWord: false,
			useRegex: true
		});
		const s = createFindState(
			() => ed,
			() => null,
			() => false
		);
		s.syncFindState();
		expect(s.findTotal).toBe(3);
		expect(s.findIndex).toBe(2);
		expect(s.findCaseSensitive).toBe(true);
		expect(s.findRegex).toBe(true);
		expect(s.findWholeWord).toBe(false);
	});

	it('syncFindState defaults currentIndex to -1 when missing', () => {
		const ed = mockEditor({ results: [], caseSensitive: false, wholeWord: false, useRegex: false });
		const s = createFindState(
			() => ed,
			() => null,
			() => false
		);
		s.syncFindState();
		expect(s.findIndex).toBe(-1);
	});

	it('syncFindState is no-op without editor or storage', () => {
		const s1 = createFindState(
			() => null,
			() => null,
			() => false
		);
		expect(() => s1.syncFindState()).not.toThrow();
		const ed = mockEditor(undefined);
		(ed as unknown as { storage: unknown }).storage = {};
		const s2 = createFindState(
			() => ed,
			() => null,
			() => false
		);
		expect(() => s2.syncFindState()).not.toThrow();
	});

	it('toggleFindOption flips case and calls command', () => {
		const setCaseSensitive = vi.fn();
		const ed = mockEditor(
			{ currentIndex: 0, results: [], caseSensitive: false, wholeWord: false, useRegex: false },
			{ setCaseSensitive, setWholeWord: vi.fn(), setUseRegex: vi.fn() }
		);
		const s = createFindState(
			() => ed,
			makeContainer,
			() => false
		);
		s.toggleFindOption('case');
		expect(setCaseSensitive).toHaveBeenCalledWith(true);
	});

	it('stepFind calls goToNextResult / goToPreviousResult', () => {
		const goToNextResult = vi.fn();
		const goToPreviousResult = vi.fn();
		const ed = mockEditor(
			{ currentIndex: 0, results: [1], caseSensitive: false, wholeWord: false, useRegex: false },
			{ goToNextResult, goToPreviousResult }
		);
		const s = createFindState(
			() => ed,
			makeContainer,
			() => false
		);
		s.stepFind(1);
		expect(goToNextResult).toHaveBeenCalled();
		s.stepFind(-1);
		expect(goToPreviousResult).toHaveBeenCalled();
	});

	it('replaceCurrent guards on findTotal===0', () => {
		const replace = vi.fn();
		const ed = mockEditor(
			{ currentIndex: -1, results: [], caseSensitive: false, wholeWord: false, useRegex: false },
			{ replace }
		);
		const s = createFindState(
			() => ed,
			makeContainer,
			() => false
		);
		s.syncFindState();
		s.replaceCurrent();
		expect(replace).not.toHaveBeenCalled();
	});

	it('clearSearch delegates to editor', () => {
		const clearSearch = vi.fn();
		const ed = mockEditor({}, { clearSearch });
		const s = createFindState(
			() => ed,
			() => null,
			() => false
		);
		s.clearSearch();
		expect(clearSearch).toHaveBeenCalled();
	});

	it('setters work', () => {
		const s = createFindState(
			() => null,
			() => null,
			() => false
		);
		s.findTerm = 'hello';
		expect(s.findTerm).toBe('hello');
		s.findReplaceTerm = 'bye';
		expect(s.findReplaceTerm).toBe('bye');
		s.findReplaceOpen = true;
		expect(s.findReplaceOpen).toBe(true);
	});

	it('close without a panel still clears search and refocuses the editor', () => {
		const clearSearch = vi.fn();
		const run = vi.fn();
		const ed = {
			storage: {},
			commands: { clearSearch },
			chain: () => ({ focus: () => ({ run }) })
		} as unknown as import('@tiptap/core').Editor;
		const s = createFindState(
			() => ed,
			() => null,
			() => false
		);
		s.close();
		expect(clearSearch).toHaveBeenCalled();
		expect(run).toHaveBeenCalled();
	});
});

describe('find bar lifecycle', () => {
	/** Editor mock with a non-empty selection, for seedFromSelection. */
	function mockSelectableEditor(text: string, cmds: Record<string, unknown> = {}) {
		return {
			storage: {
				findAndReplace: {
					currentIndex: -1,
					results: [],
					caseSensitive: false,
					wholeWord: false,
					useRegex: false
				}
			},
			commands: cmds,
			state: {
				selection: { from: 0, to: 5, empty: false },
				doc: { textBetween: () => text }
			},
			chain: () => ({ focus: () => ({ run: vi.fn() }) })
		} as unknown as import('@tiptap/core').Editor;
	}

	/** Find state wired to a real panel state, hooks connected like Editor.svelte. */
	function makeWired(ed: import('@tiptap/core').Editor | null, readonly = false) {
		const panel = createPanelState({
			getWrapEl: () => null,
			getReadonly: () => readonly
		});
		const s = createFindState(
			() => ed,
			() => null,
			() => readonly,
			() => panel
		);
		// Hooks must be registered BEFORE any open fires them — as in Editor.svelte.
		panel.setPanelHooks(s.panelHooks);
		return { s, panel };
	}

	it('open-ness is owned by the panel slot (find bar renders when the slot says so)', () => {
		const { s, panel } = makeWired(null);
		const el = document.createElement('button');
		panel.toggleMenu('find', el);
		expect(panel.openMenu).toBe('find');
		panel.toggleMenu('color', el);
		expect(panel.openMenu).toBe('color');
		expect(s.findTerm).toBe('');
	});

	it('open() seeds the selection into the term and searches immediately', () => {
		const setSearchTerm = vi.fn();
		const ed = mockSelectableEditor('hello world', { setSearchTerm });
		const { s, panel } = makeWired(ed);
		s.open(null);
		expect(panel.openMenu).toBe('find');
		expect(s.findTerm).toBe('hello world');
		expect(setSearchTerm).toHaveBeenCalledWith('hello world');
	});

	it('toolbar open path (toggleMenu find) behaves like Ctrl+F: seeds and searches', () => {
		const setSearchTerm = vi.fn();
		const ed = mockSelectableEditor('hello world', { setSearchTerm });
		const { s, panel } = makeWired(ed);
		panel.toggleMenu('find', document.createElement('button'));
		expect(panel.openMenu).toBe('find');
		expect(s.findTerm).toBe('hello world');
		expect(setSearchTerm).toHaveBeenCalledWith('hello world');
	});

	it('open() keeps an empty term when the selection is empty', () => {
		const setSearchTerm = vi.fn();
		const ed = mockSelectableEditor('', { setSearchTerm });
		(ed.state.selection as { empty: boolean }).empty = true;
		const { s } = makeWired(ed);
		s.open(null);
		expect(s.findTerm).toBe('');
		expect(setSearchTerm).toHaveBeenCalledWith('');
	});

	it('closing via panel clears the search and refocuses the editor', () => {
		const clearSearch = vi.fn();
		const run = vi.fn();
		const ed = {
			storage: {
				findAndReplace: { results: [], caseSensitive: false, wholeWord: false, useRegex: false }
			},
			commands: { clearSearch, setSearchTerm: vi.fn() },
			state: { selection: { from: 0, to: 0, empty: true } },
			chain: () => ({ focus: () => ({ run }) })
		} as unknown as import('@tiptap/core').Editor;
		const { s, panel } = makeWired(ed);
		s.open(null);
		panel.closeMenu(); // e.g. Escape via panelKeys, or another panel displacing
		expect(clearSearch).toHaveBeenCalled();
		expect(run).toHaveBeenCalled();
		expect(panel.openMenu).toBe(null);
	});

	it('close() is a no-op when find does not own the slot', () => {
		const clearSearch = vi.fn();
		const ed = mockEditor({}, { clearSearch });
		const { s, panel } = makeWired(ed);
		panel.toggleMenu('color', document.createElement('button'));
		s.close();
		expect(panel.openMenu).toBe('color');
		expect(clearSearch).not.toHaveBeenCalled();
	});

	it('open() is force-open: re-seeds when already open (Ctrl+F again)', () => {
		const setSearchTerm = vi.fn();
		const ed = mockSelectableEditor('hello world', { setSearchTerm });
		const { s, panel } = makeWired(ed);
		s.open(null);
		s.findTerm = '';
		s.open(null); // second Ctrl+F
		expect(panel.openMenu).toBe('find');
		expect(s.findTerm).toBe('hello world');
		expect(setSearchTerm).toHaveBeenCalledTimes(2);
	});

	it('displacing find with another panel clears the search (hook cleanup)', () => {
		const clearSearch = vi.fn();
		const ed = mockSelectableEditor('hello world', { clearSearch, setSearchTerm: vi.fn() });
		const { s, panel } = makeWired(ed);
		s.open(null);
		panel.toggleMenu('color', document.createElement('button'));
		expect(panel.openMenu).toBe('color');
		expect(clearSearch).toHaveBeenCalled();
	});
});
