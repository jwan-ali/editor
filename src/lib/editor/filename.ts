// File names for downloads, shared by the Markdown and the Word export so that a title gives the
// same name in both.

/**
 * The longest name without its extension, in BYTES: file systems allow 255, and an emoji takes
 * four.
 */
export const MAX_FILENAME_BYTES = 100;

// Module scope (not per call): one encoder per app, not per filename.
const SHARED_ENCODER = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

/** Truncate code points to a UTF-8 byte budget without splitting a
 * character (Array.from already keeps surrogate pairs intact). */
function truncateToBytes(chars: string[], maxBytes: number): string[] {
  const out: string[] = [];
  let bytes = 0;
  for (const ch of chars) {
    const len = SHARED_ENCODER ? SHARED_ENCODER.encode(ch).length : ch.length;
    if (bytes + len > maxBytes) break;
    out.push(ch);
    bytes += len;
  }
  return out;
}

/** Windows-reserved basenames: never hand one out (with or without the
 * extension the caller appends after this stem). */
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** A page title as a file name without an extension. `'untitled'` for none. */
export function safeFilenameBase(title: string | null | undefined): string {
  const input = title ?? "";
  // Array.from (not slice): slicing a UTF-16 string can split a surrogate
  // pair and leave a lone surrogate in the filename.
  const base = truncateToBytes(
    Array.from(
      input
        .trim()
        // Line breaks would break the HTTP header, and direction marks can disguise an extension.
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x1F\x7F]/g, "-")
        .replace(/[\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF]/g, "")
        .replace(/[\\/:*?"<>|]/g, "-")
        .replace(/\s+/g, "-")
        .replace(/-+/g, "-"),
    ),
    MAX_FILENAME_BYTES,
  )
    .join("")
    .replace(/^[-.]+|[-.\s]+$/g, "");
  if (!base) return "untitled";
  if (WINDOWS_RESERVED_RE.test(base)) return `_${base}`;
  return base;
}

/**
 * The extensions the exports add, removed from a title first so that it does not get two. Only our
 * own: a title may well end in `.txt`.
 */
const OWN_EXTENSION_RES: readonly RegExp[] = [/\.md$/i, /\.markdown$/i, /\.docx$/i];

/**
 * Remove such an extension, also a repeated one. Without the `g` flag, which would carry its
 * position from one call to the next.
 */
export function stripOwnExtension(stem: string): string {
  let out = stem;
  // Stops by itself; four is the limit.
  for (let pass = 0; pass < 4; pass++) {
    const next = OWN_EXTENSION_RES.reduce((acc, re) => acc.replace(re, ""), out);
    if (next === out) break;
    out = next;
  }
  return out;
}

/** The `Content-Disposition` header of a .docx download. */
export function docxContentDisposition(stem: string | null | undefined): string {
  const safeStem = safeFilenameBase(stripOwnExtension((stem ?? "").trim()));
  const fallbackStem =
    Array.from(safeStem, (char) => (/[\x20-\x7e]/.test(char) ? char : "_")).join("") || "download";
  let encodedStem: string;
  try {
    encodedStem = encodeURIComponent(`${safeStem}.docx`);
  } catch {
    // Half an emoji in the title cannot be encoded. The plain name above still works.
    encodedStem = encodeURIComponent("download.docx");
  }
  encodedStem = encodedStem.replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallbackStem}.docx"; filename*=UTF-8''${encodedStem}`;
}
