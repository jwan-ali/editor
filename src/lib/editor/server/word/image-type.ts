type SniffedImage = { mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; ext: string };

export function sniffImage(buf: Buffer): SniffedImage | null {
  if (buf.length >= 8 && buf.toString("hex", 0, 8) === "89504e470d0a1a0a") {
    return { mime: "image/png", ext: "png" };
  }
  if (buf.length >= 3 && buf.toString("hex", 0, 3) === "ffd8ff") {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString("ascii", 0, 6))) {
    return { mime: "image/gif", ext: "gif" };
  }
  if (
    buf.length >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}
