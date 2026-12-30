/** Max alt-text length for images (a file name can be 255 characters). */
export const MAX_ALT_LENGTH = 100;

/** Trimmed and cut to `MAX_ALT_LENGTH` code points. `Array.from`, never `slice`, which can
 * leave half of a surrogate pair in the document. */
export function clampImageAlt(value: string): string {
  const chars = Array.from(value.trim());
  if (chars.length <= MAX_ALT_LENGTH) return chars.join("");
  return chars.slice(0, MAX_ALT_LENGTH).join("").trimEnd();
}

/** A file name as alt text: no extension, clamped, "Image" when nothing is left. */
export function altFromFileName(name: string): string {
  return clampImageAlt(name.replace(/\.[^.]*$/, "")) || "Image";
}
