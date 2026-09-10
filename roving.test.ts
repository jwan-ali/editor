import { describe, expect, it } from 'vitest';
import { wrapIndex } from './roving';

describe('wrapIndex', () => {
	it('wraps forward from last to first', () => expect(wrapIndex(4, 5, 1)).toBe(0));
	it('wraps backward from first to last', () => expect(wrapIndex(0, 5, -1)).toBe(4));
	it('steps within bounds', () => expect(wrapIndex(1, 5, 1)).toBe(2));
	it('handles large deltas via mod', () => expect(wrapIndex(0, 5, 6)).toBe(1));
	it('returns 0 for empty list', () => expect(wrapIndex(0, 0, 1)).toBe(0));
	it('negative index wraps', () => expect(wrapIndex(-1, 5, 1)).toBe(0));
});
