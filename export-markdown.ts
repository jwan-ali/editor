// Client-side markdown export for KB pages. The document is stored as
// ProseMirror JSON; markdown is a one-way serialization (`editor.getMarkdown()`),
// so exporting is a pure download — nothing round-trips back through markdown.

import { safeFilenameBase } from './filename';

/** Turns a page title into a safe download filename. */
export function markdownFilename(title: string): string {
	return `${safeFilenameBase(title)}.md`;
}

/** Triggers a browser download of `markdown` as a .md file. */
export function downloadMarkdownFile(filename: string, markdown: string): void {
	const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
	const url = URL.createObjectURL(blob);
	const a = document.createElement('a');
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	a.remove();
	// Deferred: revoking synchronously can pull the URL before the browser
	// has taken its own reference for the download (notably Firefox/mobile).
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
