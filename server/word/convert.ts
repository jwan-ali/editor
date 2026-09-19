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

import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { markdownToPageContent } from '../to-json';

import { MAX_IMAGE_BYTES } from '../../constants';

/** Cap for the input buffer: interactive uploads cap at 5 MB; a whole .docx
 * re-encoded via Buffer doubles memory, so reject absurd inputs early
 * instead of OOMing the import route. */
const MAX_DOCX_BYTES = 50 * 1024 * 1024;

const DEFAULT_UPLOADS_DIR = resolve('static/uploads');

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
}

/**
 * Convert a .docx buffer to the stored KB content format.
 *
 * `uploadsDir` is injectable for tests; it defaults to `static/uploads`, which
 * is created lazily. Images that cannot be written (unsniffable bytes, disk
 * error) fall back to their original data-URI — the link still renders at view
 * time rather than turning the import into a 500.
 */
export async function docxToPageContent(
	buffer: Buffer,
	helpers: DocxConversionHelpers,
	uploadsDir: string = DEFAULT_UPLOADS_DIR
): Promise<DocxConversionResult> {
	if (buffer.length > MAX_DOCX_BYTES) {
		throw new Error(`Word document too large (max ${MAX_DOCX_BYTES / 1024 / 1024} MB).`);
	}
	// mammoth is a big pure-JS dependency used only by this import surface —
	// dynamically imported so it never loads at startup.
	const { convertToHtml, images } = await import('mammoth');

	let saved = 0;
	// One uploads-dir ensure per import, not per image. A failed ensure
	// degrades every image to its data-URI fallback via the write below —
	// the import still succeeds.
	await mkdir(uploadsDir, { recursive: true }).catch(() => {});
	const result = await convertToHtml(
		{ buffer },
		{
			convertImage: images.imgElement(async (image) => {
				// Base64 read is the documented mammoth API; the buffer is
				// sniffed so only supported raster formats (PNG/JPEG/WebP) are
				// written — matching the rest of the app's upload handling.
				const raw = Buffer.from(await image.read('base64'), 'base64');
				// Oversized/unsniffable images fall back to data-URI: the link
				// still renders at view time rather than failing the import.
				if (raw.length > MAX_IMAGE_BYTES) {
					const sniffed = helpers.sniffImage(raw);
					const mime = sniffed?.mime ?? 'application/octet-stream';
					return { src: `data:${mime};base64,${raw.toString('base64')}` };
				}
				const sniffed = helpers.sniffImage(raw);
				if (!sniffed)
					return { src: `data:application/octet-stream;base64,${raw.toString('base64')}` };
				try {
					const name = docxImageFileName(sniffed.ext);
					await writeFile(resolve(uploadsDir, name), raw);
					saved++;
					return { src: `/uploads/${name}` };
				} catch {
					return { src: `data:${sniffed.mime};base64,${raw.toString('base64')}` };
				}
			})
		}
	);

	const content = await markdownToPageContent(helpers.htmlToMarkdown(result.value));
	return { content, title: extractTitle(result.value, helpers.decodeEntities), imagesSaved: saved };
}

/** First heading's text (`<h1>`…`<h6>`), entity-decoded, or null. */
function extractTitle(html: string, decodeEntities: (s: string) => string): string | null {
	const m = html.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i);
	if (!m) return null;
	const text = decodeEntities(m[1].replace(/<[^>]+>/g, '')).trim();
	return text || null;
}

/**
 * Non-colliding basename for an extracted docx image. `docx-` prefix tells an
 * operator where the file came from; 64 random bits prevent two imports of
 * the same document overwriting each other.
 */
function docxImageFileName(ext: string): string {
	return `docx-${randomBytes(8).toString('hex')}.${ext}`;
}
