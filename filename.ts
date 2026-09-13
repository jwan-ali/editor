// Shared download-filename sanitization for KB exports. Used by the client-side
// markdown export (export-markdown.ts) and the server-side .docx endpoint, so
// both produce the same basename for the same title.

/** Cap for the stem: a 500-char title must not become a 500-char filename
 * (classic filesystem limits are 255 bytes; leave room for extension/suffixes). */
const MAX_FILENAME_BASE = 100;

/** Turns a page title into a safe filename stem (no extension). */
export function safeFilenameBase(title: string): string {
	const base = title
		.trim()
		.replace(/[\\/:*?"<>|]/g, '-')
		.replace(/\s+/g, '-')
		.replace(/-+/g, '-')
		.slice(0, MAX_FILENAME_BASE)
		// Slicing can leave a trailing dash.
		.replace(/-+$/, '');
	return base || 'untitled';
}
