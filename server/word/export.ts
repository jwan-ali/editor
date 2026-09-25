// ---------------------------------------------------------------------------
// Stored KB content → .docx, server-side (Word export only).
//
// The stored ProseMirror JSON document is serialized to HTML with the
// editor's own headless renderer (`@tiptap/html`'s `generateHTML`, over the
// same extensions as the editor — mirroring how the WordPress import parses
// markdown with the editor's own parser, see ../to-json.ts), then the
// HTML is converted to a .docx buffer by `html-to-docx`. Both are pure JS and
// dynamically imported so they only load when an export actually runs. See
// docs/details/kb-word-import-export.md.
// ---------------------------------------------------------------------------

import type { JSONContent } from '@tiptap/core';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { MAX_IMAGE_BYTES } from '../../constants';
import { MAX_DOCX_IMAGE_BYTES, MAX_DOCX_IMAGES, truncateWordTitle } from './convert';

/** Fresh fallback document for any content the schema cannot load. A
 * factory (not a shared const): the object is handed downstream, which
 * promises nothing about non-mutation, so each fallback gets its own. */
function emptyDoc(): JSONContent {
	return { type: 'doc', content: [] };
}

function exportImageName(src: string): string | null {
	if (!src.startsWith('/uploads/')) return null;
	const raw = src.slice('/uploads/'.length).split(/[?#]/, 1)[0] ?? '';
	let name: string;
	try {
		name = decodeURIComponent(raw);
	} catch {
		return null;
	}
	return name && basename(name) === name && name !== '.' && name !== '..' ? name : null;
}

function exportImageMime(name: string, bytes: Buffer): string | null {
	const lower = name.toLowerCase();
	if (
		lower.endsWith('.png') &&
		bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
	)
		return 'image/png';
	if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
		return bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : null;
	}
	if (
		lower.endsWith('.webp') &&
		bytes.subarray(0, 4).toString() === 'RIFF' &&
		bytes.subarray(8, 12).toString() === 'WEBP'
	)
		return 'image/webp';
	return null;
}

async function inlineLocalExportImages(
	node: JSONContent,
	uploadsDir: string,
	budget: ExportImageBudget
): Promise<JSONContent> {
	const source = isRecord(node) ? node : emptyDoc();
	const attrs = isRecord(source.attrs) ? { ...source.attrs } : {};
	if (
		source.type === 'image' &&
		typeof attrs.src === 'string' &&
		attrs.src.startsWith('/uploads/')
	) {
		const name = exportImageName(attrs.src);
		if (!name) {
			attrs.src = '';
		} else {
			let cached = budget.cache.get(name);
			if (!budget.cache.has(name)) {
				if (budget.count >= MAX_DOCX_IMAGES || budget.bytes >= MAX_DOCX_IMAGE_BYTES) {
					cached = null;
					budget.cache.set(name, null);
				} else {
					try {
						const bytes = await readFile(resolve(uploadsDir, name));
						const actualMime = exportImageMime(name, bytes);
						cached =
							actualMime && bytes.length <= MAX_IMAGE_BYTES
								? {
										src: `data:${actualMime};base64,${bytes.toString('base64')}`,
										bytes: bytes.length
									}
								: null;
					} catch {
						cached = null;
					}
					budget.cache.set(name, cached);
				}
			}
			if (
				cached &&
				budget.count < MAX_DOCX_IMAGES &&
				budget.bytes + cached.bytes <= MAX_DOCX_IMAGE_BYTES
			) {
				budget.count++;
				budget.bytes += cached.bytes;
				attrs.src = cached.src;
			} else {
				attrs.src = '';
			}
		}
	}
	const content: JSONContent[] = [];
	if (Array.isArray(source.content)) {
		for (const child of source.content) {
			content.push(await inlineLocalExportImages(child as JSONContent, uploadsDir, budget));
		}
	}
	return {
		...source,
		...(Object.keys(attrs).length ? { attrs } : {}),
		...(content.length ? { content } : {})
	} as JSONContent;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isContentNode(value: unknown): value is JSONContent {
	if (!isRecord(value) || typeof value.type !== 'string') return false;
	if (value.content !== undefined && !Array.isArray(value.content)) return false;
	if (value.attrs !== undefined && !isRecord(value.attrs)) return false;
	return (value.content ?? []).every((child) => isContentNode(child));
}

export function sanitizeExportImages(node: JSONContent): JSONContent {
	const source = isRecord(node) ? node : emptyDoc();
	const attrs = isRecord(source.attrs) ? { ...source.attrs } : {};
	if (source.type === 'image' && typeof attrs.src === 'string') {
		const src = attrs.src.trim();
		attrs.src = src;
		if (!(src.startsWith('/uploads/') || /^data:image\/(?:png|jpeg|jpg|webp);/i.test(src)))
			attrs.src = '';
	}
	const content = Array.isArray(source.content)
		? source.content.map((child) => sanitizeExportImages(child as JSONContent))
		: undefined;
	return {
		...source,
		...(Object.keys(attrs).length ? { attrs } : {}),
		...(content ? { content } : {})
	} as JSONContent;
}

/** Parse stored content defensively: invalid JSON or a valid-JSON non-doc
 * (e.g. a persisted `{}`) falls back to an empty document instead of
 * throwing into a 500 — mirroring the editor's own `onContentError`
 * contract on the mount path (see `mount-editor.ts`). Uses console.warn as
 * the server breadcrumb (no app logger inside the portable module); callers
 * seeing repeated warnings should surface their own signal. */
function safeParseContent(content: string): JSONContent {
	if (!content) return emptyDoc();
	let parsed: unknown;
	try {
		parsed = JSON.parse(content);
	} catch {
		console.warn('Editor: stored content is not valid JSON — exporting an empty document.');
		return emptyDoc();
	}
	if (!isContentNode(parsed) || parsed.type !== 'doc') {
		console.warn('Editor: stored content is not a valid document — exporting an empty document.');
		return emptyDoc();
	}
	return parsed;
}

/**
 * Convert stored KB content (ProseMirror JSON, '' for empty) to a .docx
 * buffer. `title` becomes the document's core-properties title (truncated —
 * core-properties carries no length limit, but an uncapped heading would
 * bloat every export). Cap shared with the import path (`WORD_TITLE_MAX`,
 * UTF-16 chars).
 */
export const MAX_DOCX_EXPORT_BYTES = 100 * 1024 * 1024;

type CachedExportImage = { src: string; bytes: number };

type ExportImageBudget = {
	cache: Map<string, CachedExportImage | null>;
	count: number;
	bytes: number;
};

export async function pageContentToDocx(
	content: string,
	title: string,
	uploadsDir = resolve('static/uploads')
): Promise<Buffer> {
	const doc = await inlineLocalExportImages(
		sanitizeExportImages(safeParseContent(content)),
		uploadsDir,
		{ cache: new Map(), count: 0, bytes: 0 }
	);

	const html = await docToHtml(doc);
	const { default: htmlToDocx } = await import('html-to-docx');
	// html-to-docx's parser crashes on a completely empty body (no element to
	// convert); an empty KB page still exports as an empty paragraph. The
	// second arg is the library's header/footer slot (unused → null).
	const safeTitle = truncateWordTitle(title);
	const convert = async (source: string) => {
		try {
			return await htmlToDocx(source, null, { title: safeTitle });
		} catch (error) {
			console.warn('Editor: stored content could not be converted to DOCX.', error);
			return htmlToDocx('<p></p>', null, { title: safeTitle });
		}
	};
	const buf = await convert(html || '<p></p>');
	const outputBytes =
		typeof Blob !== 'undefined' && buf instanceof Blob
			? buf.size
			: Buffer.byteLength(buf as ArrayBuffer);
	if (outputBytes > MAX_DOCX_EXPORT_BYTES) {
		throw new Error('Exported Word document is too large.');
	}
	// Node returns a Buffer; the @types cover the browser path
	// (ArrayBuffer | Blob) — pass Buffers through unwrapped for version drift.
	if (typeof Buffer !== 'undefined' && Buffer.isBuffer(buf)) return buf;
	return Buffer.from(buf as ArrayBuffer);
}

async function docToHtml(doc: JSONContent): Promise<string> {
	try {
		const [{ generateHTML }, { createExportExtensions }] = await Promise.all([
			import('@tiptap/html'),
			import('../../extensions')
		]);
		return generateHTML(doc, await createExportExtensions());
	} catch (error) {
		console.warn('Editor: stored content could not be rendered for DOCX export.', error);
		return '<p></p>';
	}
}
