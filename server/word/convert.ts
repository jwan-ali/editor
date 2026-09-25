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

/** Cap for the input buffer: a whole .docx is re-encoded via Buffer and can
 * otherwise consume an unreasonable amount of memory, so reject oversized
 * inputs early instead of OOMing the import route. Exported so routes/tests pin
 * the contract instead of re-deriving it. */
export const MAX_DOCX_BYTES = 50 * 1024 * 1024;
export const MAX_DOCX_IMAGES = 100;
export const MAX_DOCX_IMAGE_BYTES = 50 * 1024 * 1024;
export const MAX_DOCX_CONTENT_BYTES = 10 * 1024 * 1024;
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

/** Injectable public base path for written images (tests point `uploadsDir`
 * at a temp dir whose URL is unresolvable — pass the matching base there).
 * Defaults to the WebLARS `/uploads` mount. */
const DEFAULT_UPLOADS_BASE = '/uploads';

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
	if (entries.length > MAX_DOCX_ENTRIES)
		throw new Error('Word document contains too many entries.');
	const uncompressedBytes = sumDocxUncompressedBytes(entries);
	if (uncompressedBytes > MAX_DOCX_UNCOMPRESSED_BYTES) {
		throw new Error('Word document expands beyond the allowed size.');
	}
	// mammoth is a big pure-JS dependency used only by this import surface —
	// dynamically imported so it never loads at startup.
	const { convertToHtml, images } = await import('mammoth');

	let saved = 0;
	let imageBytes = 0;
	const writtenFiles: string[] = [];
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
					// Base64 read is the documented mammoth API; the buffer is
					// sniffed so only supported raster formats (PNG/JPEG/WebP) are
					// written — matching the rest of the app's upload handling.
					// Oversized, unsniffable or unwritable images are skipped
					// (empty src → dropped downstream): embedding a multi-MB
					// data-URI would trip the markdown cap into a 500 anyway.
					const raw = Buffer.from(await image.read('base64'), 'base64');
					if (
						raw.length > MAX_IMAGE_BYTES ||
						saved >= MAX_DOCX_IMAGES ||
						imageBytes + raw.length > MAX_DOCX_IMAGE_BYTES
					)
						return { src: '' };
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
		await Promise.all(writtenFiles.map((path) => unlink(path).catch(() => undefined)));
		throw error;
	}

	let content: string;
	try {
		content = await markdownToPageContent(helpers.htmlToMarkdown(result.value));
		if (Buffer.byteLength(content, 'utf8') > MAX_DOCX_CONTENT_BYTES) {
			throw new Error('Converted Word document is too large.');
		}
	} catch (error) {
		await Promise.all(writtenFiles.map((path) => unlink(path).catch(() => undefined)));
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
 * single home so the two surfaces cannot drift. Units are UTF-16 chars
 * (titles are short UI strings, not byte-budgeted filenames — see
 * `MAX_FILENAME_BYTES` for the byte side). */
export const WORD_TITLE_MAX = 200;
/** First heading's text (`<h1>`…`<h6>`), entity-decoded, truncated, or null. */
function extractTitle(html: string, decodeEntities: (s: string) => string): string | null {
	const m = html.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i);
	if (!m) return null;
	// Strip tags without breaking on `a > b`: only `<letter …>` looks like a tag.
	const text = decodeEntities(m[1].replace(/<\/?[a-zA-Z][^>]*>/g, '')).trim();
	if (!text) return null;
	return text.length > WORD_TITLE_MAX ? text.slice(0, WORD_TITLE_MAX) : text;
}

/**
 * Non-colliding basename for an extracted docx image. `docx-` prefix tells an
 * operator where the file came from; 64 random bits prevent two imports of
 * the same document overwriting each other.
 */
function docxImageFileName(ext: string): string {
	return `docx-${randomBytes(8).toString('hex')}.${ext}`;
}
