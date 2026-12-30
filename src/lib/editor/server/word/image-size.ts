// The format and pixel size of an embedded image, read from its header. Word needs both
// stated. See docs/details/editor-docx.md.

import { sniffImage, type SniffedImage } from "./image-type.js";

type ImageInfo = { type: SniffedImage["ext"]; width: number; height: number };

function jpegSize(bytes: Buffer): ImageInfo | null {
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    // Fill bytes, and the markers that carry no length.
    if (marker === 0xff) at += 1;
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) at += 2;
    // Start-of-frame: every C0–CF marker but the three that are tables.
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { type: "jpg", height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    else at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

function webpSize(bytes: Buffer): ImageInfo | null {
  if (bytes.length < 30) return null;
  const chunk = bytes.toString("latin1", 12, 16);
  if (chunk === "VP8X")
    return {
      type: "webp",
      width: bytes.readUIntLE(24, 3) + 1,
      height: bytes.readUIntLE(27, 3) + 1,
    };
  if (chunk === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return { type: "webp", width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk !== "VP8 ") return null;
  return {
    type: "webp",
    width: bytes.readUInt16LE(26) & 0x3fff,
    height: bytes.readUInt16LE(28) & 0x3fff,
  };
}

function header(bytes: Buffer): ImageInfo | null {
  const type = sniffImage(bytes)?.ext;
  if (type === "png" && bytes.length >= 24)
    return { type, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (type === "gif" && bytes.length >= 10)
    return { type, width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  if (type === "jpg") return jpegSize(bytes);
  if (type === "webp") return webpSize(bytes);
  return null;
}

/** `null` when the bytes are not an image Word can be given. */
export function imageInfo(bytes: Buffer): ImageInfo | null {
  const info = header(bytes);
  return info && info.width > 0 && info.height > 0 ? info : null;
}
