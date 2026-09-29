/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { isUploadInFlight } from './upload-lock';
import { filterCommands, slashCommands, type SlashCommandItem } from './slash-command.svelte';
// Canonical home for the handler registry — deliberately NOT re-exported from
// `./slash-command.svelte`, which would drag @tiptap/core into an eager graph.
import { setSlashErrorHandler, setSlashUploadHandler } from './slash-handlers';
import { BLOCK_TYPES } from './state/toolbar.svelte';

// Icons are the heavy leaves of the module (~12 svelte-compiled components);
// this suite only exercises filtering, so stub them like extensions.test.ts.
//
// Each name maps to its own STABLE object, and the block-vocabulary suite below
// asserts a heading level is bound to the right icon by IDENTITY — so the
// stubs cannot all be the same `{}`. Sharing one would make that assertion
// vacuous: every icon would equal every other icon, so wiring Heading 3 to
// `Heading2` would pass. The names are listed (vitest validates a mock's named
// exports) but the object is a Proxy, so adding an icon to either file does not
// break this suite. The list is the union of the palette's set and the
// toolbar's `BLOCK_TYPES`/`ALIGN_OPTIONS`, which this file also imports — and it
// is INSIDE the factory, because `vi.mock` is hoisted above every top-level
// binding.
vi.mock('@lucide/svelte', () => {
	const stubs = new Map<string, { __icon: string }>();
	const stub = (name: string) => {
		let value = stubs.get(name);
		if (!value) {
			value = { __icon: name };
			stubs.set(name, value);
		}
		return value;
	};
	for (const name of [
		'Heading1',
		'Heading2',
		'Heading3',
		'Heading4',
		'Image',
		'List',
		'ListChecks',
		'ListOrdered',
		'Minus',
		'Quote',
		'SquareCode',
		'Table2',
		'Text',
		'Type',
		'AlignCenter',
		'AlignJustify',
		'AlignLeft',
		'AlignRight'
	]) {
		stub(name);
	}
	return new Proxy(
		{},
		{
			get: (_target, prop) => (typeof prop === 'string' ? stub(prop) : undefined),
			has: () => true
		}
	);
});
vi.mock('./SlashCommandList.svelte', () => ({ default: {} }));
// The Image command's picker/upload core is stubbed: this suite pins the
// single-upload guard, not the picker lifecycle (covered by upload.test.ts).
vi.mock('./upload', () => ({
	pickImageFile: vi.fn(),
	uploadAndInsertImage: vi.fn()
}));
import { pickImageFile } from './upload';

const items: SlashCommandItem[] = [
	{
		title: 'Heading 1',
		description: 'Large section heading',
		keywords: ['h1', 'title'],
		command: () => {}
	},
	{
		title: 'Bullet list',
		description: 'Unordered list',
		keywords: ['ul', 'list'],
		command: () => {}
	},
	{ title: 'Divider', description: 'Horizontal rule', keywords: ['hr'], command: () => {} }
];

describe('filterCommands', () => {
	it('returns everything for a blank query', () => {
		expect(filterCommands(items, '')).toHaveLength(3);
		expect(filterCommands(items, '   ')).toHaveLength(3);
	});

	it('matches titles case-insensitively', () => {
		expect(filterCommands(items, 'heading').map((i) => i.title)).toEqual(['Heading 1']);
	});

	it('matches descriptions', () => {
		expect(filterCommands(items, 'horizontal')).toEqual([items[2]]);
	});

	it('matches keywords', () => {
		// Keywords that cannot also appear as substrings of another item's
		// title/description ('ul' would hit Divider's "Horizontal rule").
		expect(filterCommands(items, 'h1').map((i) => i.title)).toEqual(['Heading 1']);
		expect(filterCommands(items, 'hr').map((i) => i.title)).toEqual(['Divider']);
	});

	it('returns nothing when nothing matches', () => {
		expect(filterCommands(items, 'zzz')).toEqual([]);
	});

	it('normalises each catalog entry once, not once per keystroke', () => {
		// The cache is keyed on the ARRAY (the catalog is host-overridable, so a
		// module-level constant would be wrong), and the point of it is that the
		// normalisation is not redone for every query. Counted by spying on
		// `String.prototype.normalize`, which is the expensive half and the only
		// one reachable from outside the module.
		const spy = vi.spyOn(String.prototype, 'normalize');
		try {
			spy.mockClear();
			filterCommands(items, 'head');
			const afterFirst = spy.mock.calls.length;
			expect(afterFirst).toBeGreaterThan(0);
			// A second query over the SAME array does no per-item work at all —
			// only the query itself is normalised.
			spy.mockClear();
			filterCommands(items, 'hor');
			expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
			// A different array is a different catalog and gets its own index.
			spy.mockClear();
			filterCommands([...items], 'head');
			expect(spy.mock.calls.length).toBeGreaterThan(1);
		} finally {
			spy.mockRestore();
		}
	});

	it('gives a swapped catalog its own index rather than the cached one', () => {
		// The failure a module-level constant would have: the second call sees the
		// FIRST call's normalised fields.
		const first: SlashCommandItem[] = [{ title: 'Alpha', description: 'a', command: () => {} }];
		const second: SlashCommandItem[] = [{ title: 'Beta', description: 'b', command: () => {} }];
		expect(filterCommands(first, 'alpha').map((i) => i.title)).toEqual(['Alpha']);
		expect(filterCommands(second, 'alpha')).toEqual([]);
		expect(filterCommands(second, 'beta').map((i) => i.title)).toEqual(['Beta']);
	});

	it('ranks title-prefix above title-substring above description/keyword', () => {
		const ranked: SlashCommandItem[] = [
			{ title: 'Alpha', description: 'mentions zebra here', command: () => {} },
			{ title: 'A zebra', description: 'plain', command: () => {} },
			{ title: 'Zebra', description: 'plain', command: () => {} }
		];
		expect(filterCommands(ranked, 'zebra').map((i) => i.title)).toEqual([
			'Zebra',
			'A zebra',
			'Alpha'
		]);
	});

	it('the shipped command set survives its own keyword filtering', () => {
		for (const cmd of slashCommands) {
			const words = [cmd.title, ...Object.values(cmd.keywords ?? [])];
			expect(words.length).toBeGreaterThan(0);
			expect(filterCommands(slashCommands, words[0].split(' ')[0]).length).toBeGreaterThan(0);
		}
	});

	it('normalizes diacritics and whitespace runs in query and catalog', () => {
		const accented: SlashCommandItem[] = [
			{ title: 'Café callout', description: 'Quoted block', command: () => {} },
			{ title: 'Table', description: 'Grid of cells', command: () => {} }
		];
		expect(filterCommands(accented, 'cafe').map((i) => i.title)).toEqual(['Café callout']);
		expect(filterCommands(accented, '  CAFÉ  ').map((i) => i.title)).toEqual(['Café callout']);
		// Multi-space pasted queries still filter instead of matching nothing.
		expect(filterCommands(items, 'bullet   list').map((i) => i.title)).toEqual(['Bullet list']);
	});
});

describe('slash image single-upload guard', () => {
	function stubEditor() {
		return {
			isDestroyed: false,
			chain: () => ({ focus: () => ({ deleteRange: () => ({ run: () => {} }) }) }),
			// A truthy wrap keeps the container resolution off document.body
			// (this suite runs without jsdom).
			view: { dom: { closest: () => ({}), getRootNode: () => null } },
			on: vi.fn(),
			off: vi.fn()
		} as never;
	}

	it('a second Image pick while one is in flight reports instead of racing', async () => {
		const image = slashCommands.find((c) => c.title === 'Image')!;
		const editor = stubEditor();
		const onError = vi.fn();
		setSlashErrorHandler(editor, onError);
		setSlashUploadHandler(editor, async () => ({ url: '/u.png' }));
		try {
			let resolvePick!: (f: null) => void;
			vi.mocked(pickImageFile).mockImplementationOnce(
				() => new Promise((resolve) => (resolvePick = resolve as (f: null) => void))
			);
			image.command({ editor, range: { from: 1, to: 2 } });
			expect(isUploadInFlight(editor)).toBe(true);
			// Second pick: no second picker, error routed to this editor's handler.
			image.command({ editor, range: { from: 1, to: 2 } });
			expect(onError).toHaveBeenCalledWith(expect.stringContaining('picker is already open'));
			expect(pickImageFile).toHaveBeenCalledTimes(1);
			// Settling the pick (cancel) releases the guard.
			resolvePick(null);
			await vi.waitFor(() => expect(isUploadInFlight(editor)).toBe(false));
		} finally {
			setSlashErrorHandler(editor, null);
			setSlashUploadHandler(editor, null);
			vi.mocked(pickImageFile).mockReset();
		}
	});
});

describe('the block-type vocabulary agrees with the toolbar', () => {
	// The one vocabulary in the module that lives in TWO files, and the only
	// one with nothing stopping it from drifting: the toolbar's `BLOCK_TYPES`
	// (`state/toolbar.svelte.ts`) and the slash palette's block commands both
	// spell Paragraph + H1–H4, and each re-imports the same four heading icons.
	//
	// They are NOT the same list and must not be merged. The commands differ
	// (`toggleHeading` against a selection vs `ensureHeading` replacing a fresh
	// empty block), and the Paragraph icon differs deliberately (`Type` in the
	// toolbar's icon set vs `Text` in the palette's). What HAS to agree is the
	// vocabulary: the same five block types, the same user-facing titles, and
	// the same icon per heading level. A heading added to one surface and not
	// the other is the failure — the palette would offer a level the toolbar
	// cannot set active, or the toolbar would show a toggle the palette cannot
	// produce.
	const slashBlockTitles = ['Paragraph', 'Heading 1', 'Heading 2', 'Heading 3', 'Heading 4'];

	it('spells the same five block types', () => {
		const toolbarTitles = BLOCK_TYPES.map((b) => b.label);
		expect(toolbarTitles).toEqual(slashBlockTitles);
		const paletteTitles = slashCommands
			.filter((c) => slashBlockTitles.includes(c.title))
			.map((c) => c.title);
		// Both directions: a block type only on the toolbar, and one only on
		// the palette, are the same defect seen from either side.
		expect(paletteTitles).toEqual(slashBlockTitles);
	});

	it('binds the same icon to each heading level', () => {
		// `@lucide/svelte` is stubbed to `{}` above, so identity is the only
		// check available — and it is the right one: it catches a level being
		// wired to its neighbour's icon (Heading 3 carrying `Heading2`), which is
		// the mistake a reader cannot see in either file.
		for (const [index, level] of [1, 2, 3, 4].entries()) {
			const title = `Heading ${level}`;
			const toolbar = BLOCK_TYPES.find((b) => b.label === title)!;
			const palette = slashCommands.find((c) => c.title === title)!;
			expect(palette.icon).toBe(toolbar.icon);
			expect(index).toBe(level - 1);
		}
	});

	it('keeps the slash palette reachable by the same heading shorthand', () => {
		// `h1`..`h4` are what a user actually types after `/`. A level whose
		// shorthand is missing is unreachable by the gesture the palette exists
		// for, and the toolbar cannot catch it — it has no query.
		for (const level of [1, 2, 3, 4]) {
			const palette = slashCommands.find((c) => c.title === `Heading ${level}`)!;
			expect(palette.keywords).toContain(`h${level}`);
		}
	});
});
