export interface ImageInfo {
  width: number;
  height: number;
  ext: "png" | "jpg" | "gif" | "webp";
  contentType: string;
}

/** Reads dimensions from the file header, so no image library is needed. */
export function imageInfo(bytes: Uint8Array): ImageInfo | undefined {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) {
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), ext: "png", contentType: "image/png" };
  }
  if (b.length > 10 && b.toString("ascii", 0, 3) === "GIF") {
    return { width: b.readUInt16LE(6), height: b.readUInt16LE(8), ext: "gif", contentType: "image/gif" };
  }
  if (b.length > 30 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
    const kind = b.toString("ascii", 12, 16);
    if (kind === "VP8X") return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3), ext: "webp", contentType: "image/webp" };
    if (kind === "VP8L") {
      const bits = b.readUInt32LE(21);
      return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff), ext: "webp", contentType: "image/webp" };
    }
    if (kind === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff, ext: "webp", contentType: "image/webp" };
    return undefined;
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < b.length) {
      if (b[offset] !== 0xff) { offset += 1; continue; }
      const marker = b[offset + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      const length = b.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: b.readUInt16BE(offset + 5), width: b.readUInt16BE(offset + 7), ext: "jpg", contentType: "image/jpeg" };
      }
      offset += 2 + length;
    }
  }
  return undefined;
}

const TRACKING = /(?:pixel|tracking|tracker|beacon|analytics|doubleclick|facebook\.com\/tr|spacer|1x1|blank\.gif|logo|icon|avatar|emoji|sprite|badge|banner-ad)/i;

export const MIN_IMAGE_BYTES = 20 * 1024;
export const MAX_IMAGE_BYTES = 2.5 * 1024 * 1024;

/** Content photos and diagrams only: drops tiny files, trackers, logos, strips and oversized scans. */
export function usableImage(bytes: Uint8Array, sourceUrl: string): ImageInfo | undefined {
  if (bytes.byteLength < MIN_IMAGE_BYTES || bytes.byteLength > MAX_IMAGE_BYTES) return undefined;
  if (TRACKING.test(sourceUrl)) return undefined;
  const info = imageInfo(bytes);
  if (!info || info.width < 150 || info.height < 120) return undefined;
  const ratio = info.width / info.height;
  if (ratio > 4 || ratio < 0.25) return undefined;
  return info;
}
