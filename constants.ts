// Shared constants for the editor — single source of truth for values that
// were previously duplicated across Editor.svelte, slash-command.svelte.ts
// and the upload endpoint.

/** Maximum image upload size — mirrors `MAX_IMAGE_BYTES` in /api/kb/images. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Upload endpoint for KB images. */
export const IMAGE_UPLOAD_URL = '/api/kb/images';

/** Text colors — mid tones readable on both light and dark backgrounds. */
export const TEXT_COLORS = [
	'#ef4444',
	'#f97316',
	'#f59e0b',
	'#eab308',
	'#22c55e',
	'#10b981',
	'#14b8a6',
	'#3b82f6',
	'#6366f1',
	'#8b5cf6',
	'#a855f7',
	'#ec4899',
	'#f43f5e',
	'#6b7280'
] as const;

/** Highlight tints — same hue ramp as TEXT_COLORS at lighter lightness. */
export const HIGHLIGHT_COLORS = [
	'#fecaca',
	// One notch darker than the rest of the ramp: this tint shipped
	// before, and dropping it would stop already-highlighted text from
	// lighting up its swatch.
	'#fdba74',
	'#fde68a',
	'#fef08a',
	'#bbf7d0',
	'#a7f3d0',
	'#99f6e4',
	'#bfdbfe',
	'#c7d2fe',
	'#ddd6fe',
	'#e9d5ff',
	'#fbcfe8',
	'#fecdd3',
	'#e5e7eb'
] as const;
