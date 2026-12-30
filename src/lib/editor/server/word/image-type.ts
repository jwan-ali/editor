// An image's format, from its first bytes: a file name or a declared type can say anything.
export type SniffedImage = {
  mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  ext: "png" | "jpg" | "gif" | "webp";
};

const SIGNATURES: [RegExp, SniffedImage][] = [
  [/^\x89PNG\r\n\x1A\n/, { mime: "image/png", ext: "png" }],
  [/^\xFF\xD8\xFF/, { mime: "image/jpeg", ext: "jpg" }],
  [/^GIF8[79]a/, { mime: "image/gif", ext: "gif" }],
  [/^RIFF[^]{4}WEBP/, { mime: "image/webp", ext: "webp" }],
];

export function sniffImage(bytes: Buffer): SniffedImage | null {
  const start = bytes.toString("latin1", 0, 12);
  return SIGNATURES.find(([signature]) => signature.test(start))?.[1] ?? null;
}
