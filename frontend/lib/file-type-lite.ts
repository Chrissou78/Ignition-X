// frontend/lib/file-type-lite.ts
//
// Minimal magic-byte sniffer for the handful of image formats this app
// accepts. Avoids depending on the `file-type` package, which went through
// several breaking API/ESM changes across major versions and caused build
// failures. This checks actual file bytes, not the client-supplied
// Content-Type/extension, so it can't be spoofed by renaming a file.

export interface DetectedFileType {
  mime: string;
  ext: string;
}

export function fileTypeFromBuffer(buffer: Uint8Array | Buffer): DetectedFileType | undefined {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return { mime: "image/png", ext: "png" };
  }

  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }

  // GIF: "GIF87a" or "GIF89a"
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    return { mime: "image/gif", ext: "gif" };
  }

  // WEBP: "RIFF" .... "WEBP" — bytes 0-3 are RIFF, bytes 8-11 are WEBP,
  // bytes 4-7 are a little-endian file-size field we don't need to check.
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { mime: "image/webp", ext: "webp" };
  }

  return undefined;
}
