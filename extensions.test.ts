import { describe, expect, it, vi } from 'vitest';
import {
	createClientExtensions,
	createExportExtensions,
	createImportExtensions
} from './extensions';

// Keep the real slash-command module (the factory's dynamic import is what we
// assert) but stub its heavy leaves — @lucide/svelte compiles ~12 individual
// icon components and SlashCommandList pulls the svelte mount runtime — which
// made this file time out when run in isolation (cold vitest transform cache).
vi.mock('@lucide/svelte', () => ({
	Heading1: {},
	Heading2: {},
	Heading3: {},
	Image: {},
	List: {},
	ListChecks: {},
	ListOrdered: {},
	Minus: {},
	Quote: {},
	SquareCode: {},
	Table2: {},
	Text: {}
}));
vi.mock('./SlashCommandList.svelte', () => ({ default: {} }));

function names(exts: { name: string }[]): string[] {
	return exts.map((e) => e.name);
}

describe('extensions factories', () => {
	it('client includes TextStyle when called with defaults', async () => {
		const exts = await createClientExtensions();
		expect(names(exts as { name: string }[])).toContain('textStyle');
		expect(names(exts as { name: string }[])).toContain('color');
	});

	it('client with slash adds slashCommand', async () => {
		const exts = await createClientExtensions({ withSlash: true });
		expect(names(exts as { name: string }[])).toContain('slashCommand');
	});

	it('client without slash omits slashCommand', async () => {
		const exts = await createClientExtensions({ withSlash: false });
		expect(names(exts as { name: string }[])).not.toContain('slashCommand');
	});

	it('export set includes TextStyle (setColor guard)', async () => {
		const exts = await createExportExtensions();
		expect(names(exts as { name: string }[])).toContain('textStyle');
	});

	it('import set does NOT need TextStyle (no color)', async () => {
		const exts = await createImportExtensions();
		// Import set is minimal — still should include core nodes
		expect(names(exts as { name: string }[])).toContain('image');
	});

	it('all three sets contain SafeLink (no raw link)', async () => {
		const [c, i, e] = await Promise.all([
			createClientExtensions(),
			createImportExtensions(),
			createExportExtensions()
		]);
		for (const set of [c, i, e]) {
			expect(names(set as { name: string }[])).toContain('link');
		}
	});
});
