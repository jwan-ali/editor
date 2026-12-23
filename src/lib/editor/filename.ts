// Shared download-filename sanitization for KB exports. Used by the client-side
// markdown export (export-markdown.ts) and the server-side .docx endpoint, so
// both produce the same basename for the same title.

/** Cap for the stem in UTF-8 bytes: a 500-char title must not become a
 * 500-char filename (classic filesystem limits are 255 bytes; leave room
 * for extension/suffixes). CJK/emoji titles hit this sooner than 100 chars.
 * Units are bytes, not chars — see `truncateToBytes`. */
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

/** Turns a page title into a safe filename stem (no extension). Nullish
 * titles (a route handing `undefined`) become `'untitled'` — mirrors
 * `normalizeUrl`'s empty handling. */
export function safeFilenameBase(title: string | null | undefined): string {
  const input = title ?? "";
  // Array.from (not slice): slicing a UTF-16 string can split a surrogate
  // pair and leave a lone surrogate in the filename.
  const base = truncateToBytes(
    Array.from(
      input
        .trim()
        // C0 controls + DEL + Unicode format/bidi controls first: \n/\r
        // would otherwise flow into a Content-Disposition header (500),
        // \u202E enables `evil\u202Efdp.exe` spoofing, \u200B splits names.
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
    // Single trim pass (order-independent): leading dashes/dots and
    // trailing dashes/dots/spaces in one sweep — a sequential
    // strips left `-hello-` from `...-hello-...`.
    .replace(/^[-.]+|[-.\s]+$/g, "");
  if (!base) return "untitled";
  if (WINDOWS_RESERVED_RE.test(base)) return `_${base}`;
  return base;
}

/**
 * The extensions this module ITSELF produces, so a title carrying one is not
 * given a second: `notes.md` does not become `notes.md.md`, and a page titled
 * `Report.docx` exports as `Report.docx` through the `.docx` route — which is
 * the one that PRODUCES a `.docx`.
 *
 * **The markdown route differs, and it must.** `markdownFilename` strips
 * `.docx` (the list below is shared) and then appends `.md`, so the same title
 * is `Report.md` there and `Report.docx` through the Word route. That is the
 * extension being the format's own, not a second extension being added to a
 * stem.
 *
 * **One policy, both formats.** `markdownFilename` and `docxContentDisposition`
 * strip the same list, so the same title produces the same BASENAME whichever
 * export it goes out through — and each route then appends the extension IT
 * produces.
 *
 * `.txt` is deliberately absent, and the reason is specific rather than an
 * oversight: a `.txt` page title is a legitimate stem that happens to end in
 * three letters, and stripping it would turn a real title into `notes.md`. The
 * same reasoning excludes `.pdf` and every other real format. So this is
 * deliberately NOT "strip any known extension" — a host adding a download format
 * adds only ITS OWN here.
 */
const OWN_EXTENSION_RES: readonly RegExp[] = [/\.md$/i, /\.markdown$/i, /\.docx$/i];

/**
 * Strips a trailing extension this module would otherwise double — REPEATEDLY,
 * since `notes.md.md` is as wrong as `notes.md`.
 *
 * A fixed pass count over non-global regexes rather than a `/g` regex: `RegExp`
 * with the `g` flag carries `lastIndex` between calls, so a shared one alternates
 * between matching and not matching depending on who called last. A loop over
 * fresh, stateless patterns cannot have that bug — which is the same "shared
 * definition" argument the module makes about every other piece of state here.
 *
 * Exported for `export-markdown.ts`, whose `markdownFilename` applies the same
 * policy. That is the whole point: one list, two call sites.
 */
export function stripOwnExtension(stem: string): string {
  let out = stem;
  // Bounded, not `while`: with no extension left the `next === out` break fires
  // on the first pass, so four is a backstop against a pathological input rather
  // than the normal exit.
  for (let pass = 0; pass < 4; pass++) {
    const next = OWN_EXTENSION_RES.reduce((acc, re) => acc.replace(re, ""), out);
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * `attachment; filename="…"; filename*=UTF-8''…` for a `.docx` download.
 *
 * The stem goes through the SAME `stripOwnExtension` policy as the markdown
 * export, and is trimmed first so a title with trailing whitespace cannot escape
 * the policy the way `markdownFilename` explicitly guards against.
 */
export function docxContentDisposition(stem: string | null | undefined): string {
  const safeStem = safeFilenameBase(stripOwnExtension((stem ?? "").trim()));
  const fallbackStem =
    Array.from(safeStem, (char) => (/[\x20-\x7e]/.test(char) ? char : "_")).join("") || "download";
  let encodedStem: string;
  try {
    encodedStem = encodeURIComponent(`${safeStem}.docx`);
  } catch {
    // `URIError` from `encodeURIComponent` — a lone surrogate in the title
    // survives `safeFilenameBase` (which splits by code point, not by
    // surrogate half). The ASCII `fallbackStem` above is already computed, so
    // the download still carries a filename.
    encodedStem = encodeURIComponent("download.docx");
  }
  encodedStem = encodedStem.replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallbackStem}.docx"; filename*=UTF-8''${encodedStem}`;
}
