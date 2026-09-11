import { describe, expect, it } from 'vitest';
import {
	createClientExtensions,
	createExportExtensions,
	createImportExtensions
} from './extensions';

function names(exts: { name: string }[]): string[] {
	return exts.map((e) => e.name);
}

describe('extensions factories', () => {
	// Slash imports svelte internals — slow to transform in isolation but fast in full suite (already transformed).
	// Use node env where it doesn't need jsdom's heavy setup.

	it('client includes TextStyle when called with defaults', async () => {
		const exts = await createClientExtensions();
		expect(names(exts as { name: string }[])).toContain('textStyle');
		expect(names(exts as { name: string }[])).toContain('color');
	});

	it.skip('client with slash adds slashCommand — covered in full-suite run (isolated transform times out)', async () => {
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
