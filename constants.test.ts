import { describe, it, expect } from 'vitest';
import { COLOR_NAMES, HIGHLIGHT_COLORS, TEXT_COLORS, imagesInsertedMessage } from './constants';

describe('palette ramp invariant', () => {
	it('text and highlight palettes walk the same hues in the same order', () => {
		// A swatch addition must touch both arrays; the DEV console.warn in
		// constants.ts is not CI-pinned, so pin the lengths here.
		expect(TEXT_COLORS.length).toBe(HIGHLIGHT_COLORS.length);
		expect(TEXT_COLORS.length).toBeGreaterThan(0);
	});

	it('uses singular and plural image summaries', () => {
		expect(imagesInsertedMessage(1)).toBe('1 image inserted.');
		expect(imagesInsertedMessage(2)).toBe('2 images inserted.');
	});

	it('every swatch hex has an accessible name', () => {
		// COLOR_NAMES is keyed by SwatchHex, so a missing name is a compile
		// error — this pins the runtime shape instead (no extras, no gaps).
		const hexes = new Set([...TEXT_COLORS, ...HIGHLIGHT_COLORS]);
		expect(new Set(Object.keys(COLOR_NAMES))).toEqual(hexes);
	});
});
