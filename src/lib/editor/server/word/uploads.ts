// Where the uploads are, for the Word import that writes them and the export that reads them. A
// host has to give both the same place: otherwise the export succeeds without its images. On the
// server only, because of `node:path`. See docs/details/editor-docx.md.

import { resolve } from "node:path";

/** Public (URL-space) base path for uploaded images, as the importer rewrites
 * a written file's `src` to. Injectable per call via `uploadsBase`; this is the
 * WebLARS default. */
export const DEFAULT_UPLOADS_BASE = "/uploads";

/**
 * What the `src` of a file under `base` starts with. A slash at the end of `base` is dropped, or
 * the import and the export would disagree.
 */
export function uploadsPrefix(base: string = DEFAULT_UPLOADS_BASE): string {
  return `${base.replace(/\/+$/, "")}/`;
}

/** Disk directory the importer writes into and the exporter reads from.
 * Injectable per call via `uploadsDir`; this is the WebLARS default. */
export const DEFAULT_UPLOADS_DIR = resolve("static/uploads");

/**
 * The same for the default base. The export embeds only what starts with it: it opens files and
 * fetches nothing.
 */
export const LOCAL_UPLOAD_PREFIX = uploadsPrefix();
