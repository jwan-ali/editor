// Shared download-filename sanitization for KB exports. Used by the client-side
// markdown export (export-markdown.ts) and the server-side .docx endpoint, so
// both produce the same basename for the same title.

/** Turns a page title into a safe filename stem (no extension). */
export function safeFilenameBase(title: string): string {
	const base = title
		.trim()
		.replace(/[\\/:*?"<>|]/g, '-')
		.replace(/\s+/g, '-')
		.replace(/-+/g, '-');
	return base || 'untitled';
}
