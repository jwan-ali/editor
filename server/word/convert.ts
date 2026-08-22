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
// ---------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { sniffImage } from '$lib/server/image-type';
import { htmlToMarkdown } from '$lib/server/kb/wordpress/convert';
import { markdownToPageContent } from '../to-json';
import { decodeEntities } from '$lib/server/kb/wordpress/wxr';

const DEFAULT_UPLOADS_DIR = resolve('static/uploads');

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
	uploadsDir: string = DEFAULT_UPLOADS_DIR
): Promise<DocxConversionResult> {
	// mammoth is a big pure-JS dependency used only by this import surface —
	// dynamically imported so it never loads at startup.
	const { convertToHtml, images } = await import('mammoth');

	let saved = 0;
	const result = await convertToHtml(
		{ buffer },
		{
			convertImage: images.imgElement(async (image) => {
				// Base64 read is the documented mammoth API; the buffer is
				// sniffed so only supported raster formats (PNG/JPEG/WebP) are
				// written — matching the rest of the app's upload handling.
				const raw = Buffer.from(await image.read('base64'), 'base64');
				const sniffed = sniffImage(raw);
				if (!sniffed)
					return { src: `data:application/octet-stream;base64,${raw.toString('base64')}` };
				try {
					await mkdir(uploadsDir, { recursive: true });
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

	const content = await markdownToPageContent(htmlToMarkdown(result.value));
	return { content, title: extractTitle(result.value), imagesSaved: saved };
}

/** First heading's text (`<h1>`…`<h6>`), entity-decoded, or null. */
function extractTitle(html: string): string | null {
	const m = html.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i);
	if (!m) return null;
	const text = decodeEntities(m[1].replace(/<[^>]+>/g, '')).trim();
	return text || null;
}

/**
 * Non-colliding basename for an extracted docx image. `docx-` prefix tells an
 * operator where the file came from; the random suffix prevents two imports of
 * the same document overwriting each other.
 */
function docxImageFileName(ext: string): string {
	const hash = createHash('sha1').update(randomBytes(8)).digest('hex').slice(0, 8);
	return `docx-${hash}-${randomBytes(4).toString('hex')}.${ext}`;
}
