// ONE home for the WebLARS uploads mount, shared by the two Word paths that
// touch it: `convert.ts` WRITES images there, and `export.ts` READS them back
// for DOCX embedding. They were two independent literal pairs in two files
// while `export.ts`'s own comment claimed the prefix was hoisted "because a
// ported host rewires it in exactly one place" — there were two, and nothing
// made them agree.
//
// The failure is SILENT, which is what made it worth the file. A host that
// rewires the mount in the importer (the injectable `uploadsDir` /
// `uploadsBase` parameters exist precisely for this) and not in the exporter
// gets a valid, 200-OK `.docx` with every image missing: `exportImageName`
// returns `null` for every `src`, `sanitizeExportImages` blanks the rest, and
// nothing throws. The importer and the exporter are the only two places these
// values appear, so the one thing that had to be true is that they are the
// same value.
//
// Server-only by location, deliberately: `constants.ts` is client-visible and
// `resolve()` would drag `node:path` into the browser graph. `server/` has no
// barrel by intent (server code must never leak into the client barrel), so
// this needs no export-line changes anywhere.

import { resolve } from 'node:path';

/** Public (URL-space) base path for uploaded images, as the importer rewrites
 * a written file's `src` to. Injectable per call via `uploadsBase`; this is the
 * WebLARS default. */
export const DEFAULT_UPLOADS_BASE = '/uploads';

/** Disk directory the importer writes into and the exporter reads from.
 * Injectable per call via `uploadsDir`; this is the WebLARS default. */
export const DEFAULT_UPLOADS_DIR = resolve('static/uploads');

/** The path PREFIX whose images the exporter can read off disk — `uploadsBase`
 * plus the separator a real `src` carries.
 *
 * DERIVED rather than spelled, because the trailing slash is the whole reason
 * the two files drifted: the importer builds `${uploadsBase}/${name}` and the
 * exporter tests `src.startsWith(prefix)`, so a base without its separator
 * accepts a `src` of exactly the mount path and slices it to an empty
 * filename.
 *
 * Deliberately NARROWER than `isSafeImageSource` (the render/audit gate): the
 * exporter can only embed a file it can open, so a remote or absolute asset URL
 * is stripped rather than fetched. The two are not interchangeable and this is
 * not a drift hole — see `sanitizeExportImages`. */
export const LOCAL_UPLOAD_PREFIX = `${DEFAULT_UPLOADS_BASE}/`;
