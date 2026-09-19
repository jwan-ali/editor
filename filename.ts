// Shared download-filename sanitization for KB exports. Used by the client-side
// markdown export (export-markdown.ts) and the server-side .docx endpoint, so
// both produce the same basename for the same title.

/** Cap for the stem: a 500-char title must not become a 500-char filename
 * (classic filesystem limits are 255 bytes; leave room for extension/suffixes). */
const MAX_FILENAME_BASE = 100;

/** Windows-reserved basenames: never hand one out (with or without the
 * extension the caller appends after this stem). */
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Turns a page title into a safe filename stem (no extension). */
export function safeFilenameBase(title: string): string {
	// Array.from (not slice): slicing a UTF-16 string can split a surrogate
	// pair and leave a lone surrogate in the filename.
	const base = Array.from(
		title
			.trim()
			// C0 controls + DEL first: \n/\r would otherwise flow into a
			// Content-Disposition header (500) and are illegal on Windows.
			// eslint-disable-next-line no-control-regex
			.replace(/[\x00-\x1F\x7F]/g, '-')
			.replace(/[\\/:*?"<>|]/g, '-')
			.replace(/\s+/g, '-')
			.replace(/-+/g, '-')
	)
		.slice(0, MAX_FILENAME_BASE)
		.join('')
		// Slicing can leave a trailing dash; leading dots make dotfiles on
		// Unix and trailing dots/spaces are stripped by Windows Explorer.
		// Leading dashes (e.g. from a stripped control prefix) confuse CLI
		// flags — strip those too.
		.replace(/^-+/, '')
		.replace(/-+$/, '')
		.replace(/^\.+/, '')
		.replace(/[.\s]+$/, '');
	if (!base) return 'untitled';
	if (WINDOWS_RESERVED_RE.test(base)) return `_${base}`;
	return base;
}
