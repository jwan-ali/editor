// ---------------------------------------------------------------------------
// .docx → stored KB content, server-side (Word import only).
//
// A Word document is a ZIP of WordprocessingML; `mammoth` does the .docx →
// HTML conversion (headings, paragraphs, lists, tables, code blocks and
// images). The HTML then goes through the SAME converter pipeline as the
// WordPress import — `htmlToMarkdown` (turndown) → `markdownToPageContent`
// (the editor's headless tiptap parser into the stored ProseMirror JSON
// document) — so the produced node types match the editor's schema. See
// docs/details/kb-word-import-export.md.
//
// Images are embedded inside the .docx (media parts), never referenced by
// URL, so they are extracted with mammoth's `convertImage` handler and written
// to `static/uploads` — the same place the WordPress import re-hosts remote
// images (docs/frontend-conventions.md#uploads). The uploads dir is a
// parameter so tests can point it at a temp directory.
//
// The three helpers this pipeline borrows from the host app arrive as a
// required `helpers` argument (see DocxConversionHelpers): with them injected,
// this module imports nothing from `$lib` — the editor module is portable
// (docs/editor.md).
// ---------------------------------------------------------------------------

import JSZip from 'jszip';
import { randomBytes } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { markdownToPageContent } from '../to-json';

import { MAX_IMAGE_BYTES } from '../../constants';
import { SAFE_IMAGE_MIME_RE } from '../../safe-content';

/** Cap for the input buffer: a whole .docx is re-encoded via Buffer and can
 * otherwise consume an unreasonable amount of memory, so reject oversized
 * inputs early instead of OOMing the import route. Exported so routes/tests pin
 * the contract instead of re-deriving it. */
export const MAX_DOCX_BYTES = 50 * 1024 * 1024;
export const MAX_DOCX_IMAGES = 100;
export const MAX_DOCX_IMAGE_BYTES = 50 * 1024 * 1024;
export const MAX_DOCX_CONTENT_BYTES = 10 * 1024 * 1024;
export const MAX_DOCX_HTML_BYTES = 20 * 1024 * 1024;
export const MAX_DOCX_ENTRIES = 10_000;
export const MAX_DOCX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;

const DEFAULT_UPLOADS_DIR = resolve('static/uploads');

export function sumDocxUncompressedBytes(entries: readonly unknown[]): number {
	return entries.reduce<number>((total, entry) => {
		if ((entry as { dir?: unknown } | null)?.dir === true) return total;
		const size = (entry as { _data?: { uncompressedSize?: unknown } } | null)?._data
			?.uncompressedSize;
		if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) {
			throw new Error('Word document contains invalid ZIP size metadata.');
		}
		return total + size;
	}, 0);
}

type ZipEntryStream = {
	on: (event: string, callback: (value?: unknown) => void) => ZipEntryStream;
	resume: () => ZipEntryStream;
	pause: () => ZipEntryStream;
};

type ZipEntryWithStream = {
	dir?: unknown;
	internalStream?: (type: 'nodebuffer') => ZipEntryStream;
};

function countStreamedEntry(entry: unknown, maxBytes: number): Promise<number> {
	const candidate = entry as ZipEntryWithStream | null;
	if (!candidate || typeof candidate.internalStream !== 'function') {
		return Promise.reject(new Error('Word document contains an unreadable ZIP entry.'));
	}
	// `candidate` is a const already narrowed by the guard above, so the
	// `!` only hid a future signature change. Hoisted out of the Promise: it
	// cannot throw for a validated JSZip entry, and if it ever does the
	// caller's `.catch` handles it without a rejection wrapper.
	const stream = candidate.internalStream('nodebuffer');
	return new Promise<number>((resolve, reject) => {
		let bytes = 0;
		let settled = false;
		const fail = (error: unknown) => {
			if (settled) return;
			settled = true;
			try {
				stream.pause();
			} catch {
				reject(error instanceof Error ? error : new Error(String(error)));
				return;
			}
			reject(error instanceof Error ? error : new Error(String(error)));
		};
		stream.on('data', (value) => {
			if (settled) return;
			if (!(value instanceof Uint8Array)) {
				fail(new Error('Word document contains an invalid ZIP entry.'));
				return;
			}
			bytes += value.byteLength;
			if (bytes > maxBytes) {
				fail(new Error('Word document expands beyond the allowed size.'));
			}
		});
		stream.on('error', fail);
		stream.on('end', () => {
			if (settled) return;
			settled = true;
			resolve(bytes);
		});
		try {
			stream.resume();
		} catch (error) {
			fail(error);
		}
	});
}

export async function assertDocxArchiveSize(
	entries: readonly unknown[],
	maxBytes = MAX_DOCX_UNCOMPRESSED_BYTES
): Promise<number> {
	if (entries.length > MAX_DOCX_ENTRIES) {
		throw new Error('Word document contains too many entries.');
	}
	if (sumDocxUncompressedBytes(entries) > maxBytes) {
		throw new Error('Word document expands beyond the allowed size.');
	}
	let actualBytes = 0;
	for (const entry of entries) {
		if ((entry as { dir?: unknown } | null)?.dir === true) continue;
		actualBytes += await countStreamedEntry(entry, maxBytes - actualBytes);
		if (actualBytes > maxBytes) {
			throw new Error('Word document expands beyond the allowed size.');
		}
	}
	return actualBytes;
}

/** Injectable public base path for written images (tests point `uploadsDir`
 * at a temp dir whose URL is unresolvable — pass the matching base there).
 * Defaults to the WebLARS `/uploads` mount. */
const DEFAULT_UPLOADS_BASE = '/uploads';

function assertByteLimit(value: string, maxBytes: number, message: string): void {
	if (Buffer.byteLength(value, 'utf8') > maxBytes) throw new Error(message);
}

/** Host-injected dependencies — the WebLARS implementations live in `$lib/server`.
 * Kept required (not defaulted) so the module's portability contract can't silently regress. */
export interface DocxConversionHelpers {
	/** Magic-byte image sniffing (PNG/JPEG/WebP), `null` for anything else. */
	sniffImage: (buf: Buffer) => { mime: string; ext: string } | null;
	/** The shared turndown pipeline (wpautop/Gutenberg passes are no-ops on mammoth's output). */
	htmlToMarkdown: (html: string) => string;
	/** Named + numeric HTML entity decoder, for title extraction. */
	decodeEntities: (s: string) => string;
}

/**
 * What a successful import produced. Named and imported by the import route
 * (`kb/import/word/+page.server.ts`) so the destructured shape is one contract
 * rather than an inferred one — it was exported with zero readers, so nothing
 * held it to the return type it is paired with.
 */
export interface DocxConversionResult {
	/** The stored ProseMirror JSON document ('' for an empty document). */
	content: string;
	/** Text of the first heading in the document, or null when it has none. */
	title: string | null;
	/** How many embedded images were written to `uploadsDir`. */
	imagesSaved: number;
	/** Absolute paths of images written during conversion, for failure cleanup. */
	writtenFiles: string[];
}

/**
 * Convert a .docx buffer to the stored KB content format.
 *
 * `uploadsDir` is injectable for tests; it defaults to `static/uploads`, which
 * is created lazily. `uploadsBase` is the matching public URL base (defaults
 * to `/uploads`) — temp-dir tests pass their own so emitted URLs resolve.
 * Unwritable/unsniffable images are skipped (not embedded): a multi-MB
 * data-URI fallback would trip the 10 MB markdown cap into a 500 anyway and
 * never renders usefully.
 */
export async function docxToPageContent(
	buffer: Buffer,
	helpers: DocxConversionHelpers,
	uploadsDir: string = DEFAULT_UPLOADS_DIR,
	uploadsBase: string = DEFAULT_UPLOADS_BASE
): Promise<DocxConversionResult> {
	if (buffer.length > MAX_DOCX_BYTES) {
		throw new Error(
			`Word document too large (${(buffer.length / 1024 / 1024).toFixed(1)} MB — maximum ${MAX_DOCX_BYTES / 1024 / 1024} MB).`
		);
	}
	const archive = await JSZip.loadAsync(buffer);
	const entries = Object.values(archive.files);
	await assertDocxArchiveSize(entries);
	// mammoth is a big pure-JS dependency used only by this import surface —
	// dynamically imported so it never loads at startup.
	const { convertToHtml, images } = await import('mammoth');

	let saved = 0;
	let imageBytes = 0;
	const writtenFiles: string[] = [];
	// Both failure paths below remove the files this run wrote. One helper so
	// the list cannot grow a second un-removed file when a branch is added.
	const cleanupWritten = () =>
		Promise.all(writtenFiles.map((path) => unlink(path).catch(() => undefined)));
	// One uploads-dir ensure per import, not per image. A failed ensure
	// degrades every image to an empty src (dropped downstream) via the
	// write below — the import still succeeds. (Empty src, not a data-URI
	// fallback: embedding multi-MB data-URIs would trip the markdown cap.)
	await mkdir(uploadsDir, { recursive: true }).catch(() => {});
	let result: Awaited<ReturnType<typeof convertToHtml>>;
	try {
		result = await convertToHtml(
			{ buffer },
			{
				convertImage: images.imgElement(async (image) => {
					if (
						saved >= MAX_DOCX_IMAGES ||
						imageBytes >= MAX_DOCX_IMAGE_BYTES ||
						!SAFE_IMAGE_MIME_RE.test(image.contentType)
					) {
						return { src: '' };
					}
					const raw = Buffer.from(await image.readAsBuffer());
					if (raw.length > MAX_IMAGE_BYTES || imageBytes + raw.length > MAX_DOCX_IMAGE_BYTES) {
						return { src: '' };
					}
					const sniffed = helpers.sniffImage(raw);
					if (!sniffed || !/^[a-z0-9]+$/i.test(sniffed.ext)) return { src: '' };
					try {
						const name = docxImageFileName(sniffed.ext.toLowerCase());
						const path = resolve(uploadsDir, name);
						await writeFile(path, raw);
						saved++;
						imageBytes += raw.length;
						writtenFiles.push(path);
						return { src: `${uploadsBase}/${name}` };
					} catch {
						return { src: '' };
					}
				})
			}
		);
	} catch (error) {
		await cleanupWritten();
		throw error;
	}

	let content: string;
	try {
		assertByteLimit(
			result.value,
			MAX_DOCX_HTML_BYTES,
			'Converted Word document HTML is too large.'
		);
		const markdown = helpers.htmlToMarkdown(result.value);
		assertByteLimit(markdown, MAX_DOCX_CONTENT_BYTES, 'Converted Word document is too large.');
		content = await markdownToPageContent(markdown);
		assertByteLimit(content, MAX_DOCX_CONTENT_BYTES, 'Converted Word document is too large.');
	} catch (error) {
		await cleanupWritten();
		throw error;
	}
	return {
		content,
		title: extractTitle(result.value, helpers.decodeEntities),
		imagesSaved: saved,
		writtenFiles
	};
}

/** Title truncation for Word import/export (headings + core-properties):
 * single home so the two surfaces cannot drift. Units are Unicode code points
 * (titles are short UI strings, not byte-budgeted filenames — see
 * `MAX_FILENAME_BYTES` for the byte side). */
export const WORD_TITLE_MAX = 200;

export function truncateWordTitle(title: string, maxLength = WORD_TITLE_MAX): string {
	if (title.length <= maxLength) return title;
	return Array.from(title).slice(0, maxLength).join('');
}

/** First heading's text (`<h1>`…`<h6>`), entity-decoded, truncated, or null. */
function extractTitle(html: string, decodeEntities: (s: string) => string): string | null {
	const m = html.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i);
	if (!m) return null;
	// Strip tags without breaking on `a > b`: only `<letter …>` looks like a tag.
	const text = decodeEntities(m[1].replace(/<\/?[a-zA-Z][^>]*>/g, '')).trim();
	if (!text) return null;
	return truncateWordTitle(text);
}

/**
 * Non-colliding basename for an extracted docx image. `docx-` prefix tells an
 * operator where the file came from; 64 random bits prevent two imports of
 * the same document overwriting each other.
 */
function docxImageFileName(ext: string): string {
	return `docx-${randomBytes(8).toString('hex')}.${ext}`;
}
