/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { createFindState } from './find.svelte';

function mockEditor(storage?: Record<string, unknown>, cmds: Record<string, unknown> = {}) {
	return {
		storage: { findAndReplace: storage },
		commands: cmds
	} as unknown as import('@tiptap/core').Editor;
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
			() => document.createElement('div'),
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
			() => document.createElement('div'),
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
			() => document.createElement('div'),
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
});
