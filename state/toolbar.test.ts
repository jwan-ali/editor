import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	ALIGN_OPTIONS,
	ariaShortcut,
	BLOCK_TYPES,
	createToolbarState,
	kbShortcut,
	markPlatformReady,
	resetPlatformMemo
} from './toolbar.svelte';

function mockEditor(overrides: Record<string, unknown> = {}) {
	const defaultState = {
		isActive: vi.fn(() => false),
		getAttributes: vi.fn((name: string) =>
			name === 'textStyle' ? { color: null } : { color: null }
		),
		// readToolbar probes undo/redo directly on can() (no focus chain).
		can: vi.fn(() => ({
			undo: () => true,
			redo: () => true,
			chain: () => ({
				focus: () => ({ undo: () => ({ run: () => true }), redo: () => ({ run: () => true }) })
			})
		})),
		...overrides
	};
	return defaultState as unknown as import('@tiptap/core').Editor;
}

beforeEach(() => {
	resetPlatformMemo();
});

describe('toolbar state', () => {
	it('BLOCK_TYPES has 5 entries with unique keys', () => {
		const keys = BLOCK_TYPES.map((b) => b.key);
		expect(keys).toEqual(['paragraph', 'heading1', 'heading2', 'heading3', 'heading4']);
		expect(new Set(keys).size).toBe(5);
	});

	it('ALIGN_OPTIONS has 4 entries', () => {
		expect(ALIGN_OPTIONS.map((a) => a.key)).toEqual(['left', 'center', 'right', 'justify']);
	});

	it('BLOCK_TYPES shortcuts format lazily and carry aria keys', () => {
		for (const b of BLOCK_TYPES) {
			// Getter (not a module-load string): reads through the lazy sniff.
			expect(typeof b.shortcut).toBe('string');
			expect(b.shortcut.length).toBeGreaterThan(0);
			expect(Array.isArray([...b.keys])).toBe(true);
		}
	});

	it('ariaShortcut emits valid aria-keyshortcuts values', () => {
		// Platform-dependent modifier (Meta on Apple, Control elsewhere —
		// jsdom reports a Mac platform, so accept either branch).
		expect(ariaShortcut(['Z'])).toMatch(/^(Meta|Control)\+z$/);
		expect(ariaShortcut(['Shift', 'Z'])).toMatch(/^(Meta|Control)\+Shift\+z$/);
		expect(ariaShortcut(['Alt', '0'])).toMatch(/^(Meta|Control)\+Alt\+0$/);
	});

	it('keeps SSR and first client render platform-neutral until mount', () => {
		expect(kbShortcut(['B'])).toBe('Ctrl+B');
		expect(ariaShortcut(['B'])).toBe('Control+b');
		const platform = Object.getOwnPropertyDescriptor(Navigator.prototype, 'platform');
		Object.defineProperty(Navigator.prototype, 'platform', {
			value: 'MacIntel',
			configurable: true
		});
		try {
			markPlatformReady();
			expect(kbShortcut(['B'])).toBe('⌘B');
			expect(ariaShortcut(['B'])).toBe('Meta+b');
		} finally {
			if (platform) Object.defineProperty(Navigator.prototype, 'platform', platform);
			else delete (Navigator.prototype as unknown as Record<string, unknown>).platform;
		}
	});

	it('refreshToolbar maps isActive and getAttributes', () => {
		const editor = mockEditor({
			isActive: vi.fn((name: unknown) => name === 'bold'),
			getAttributes: vi.fn((name: string) =>
				name === 'textStyle'
					? { color: '#ef4444' }
					: name === 'highlight'
						? { color: '#fecaca' }
						: {}
			),
			can: vi.fn(() => ({
				undo: () => true,
				redo: () => false,
				chain: () => ({
					focus: () => ({ undo: () => ({ run: () => true }), redo: () => ({ run: () => false }) })
				})
			}))
		});
		const tb = createToolbarState(() => editor);
		tb.refreshToolbar();
		expect(tb.tb.bold).toBe(true);
		expect(tb.tb.italic).toBe(false);
		expect(tb.tb.color).toBe('#ef4444');
		expect(tb.tb.highlight).toBe('#fecaca');
		expect(tb.tb.undo).toBe(true);
		expect(tb.tb.redo).toBe(false);
	});

	it('refreshToolbar resolves blockType from heading levels', () => {
		const editor = mockEditor({
			isActive: vi.fn((name: unknown, opts?: unknown) => {
				if (typeof name === 'string' && name === 'heading')
					return (opts as { level: number })?.level === 2;
				return false;
			})
		});
		const tb = createToolbarState(() => editor);
		tb.refreshToolbar();
		expect(tb.tb.blockType).toBe('heading2');
		expect(tb.currentBlock.key).toBe('heading2');
	});

	it('refreshToolbar falls back to paragraph when no heading active', () => {
		const editor = mockEditor();
		const tb = createToolbarState(() => editor);
		tb.refreshToolbar();
		expect(tb.tb.blockType).toBe('paragraph');
	});

	it('refreshToolbar resolves align', () => {
		const editor = mockEditor({
			isActive: vi.fn((what: unknown) => {
				if (
					typeof what === 'object' &&
					what !== null &&
					'textAlign' in (what as Record<string, unknown>)
				) {
					return (what as { textAlign: string }).textAlign === 'center';
				}
				return false;
			})
		});
		const tb = createToolbarState(() => editor);
		tb.refreshToolbar();
		expect(tb.tb.align).toBe('center');
		expect(tb.currentAlign.key).toBe('center');
	});

	it('refreshToolbar is no-op without editor', () => {
		const tb = createToolbarState(() => null);
		expect(() => tb.refreshToolbar()).not.toThrow();
	});

	it('refreshToolbar is no-op on a destroyed editor', () => {
		const editor = mockEditor({ isDestroyed: true, isActive: vi.fn() });
		const tb = createToolbarState(() => editor);
		expect(() => tb.refreshToolbar()).not.toThrow();
		expect(editor.isActive).not.toHaveBeenCalled();
	});

	it('blockTypeItems and alignItems expose same arrays', () => {
		const tb = createToolbarState(() => null);
		expect(tb.blockTypeItems).toBe(BLOCK_TYPES);
		expect(tb.alignItems).toBe(ALIGN_OPTIONS);
	});
});
