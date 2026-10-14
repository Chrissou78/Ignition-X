import assert from "node:assert/strict";
import { acceptedLogoType, imageDimensions, isAllowedLogoUrl, sniffImageType } from "./ogLogo.js";

assert.equal(acceptedLogoType("image/png"), true);
assert.equal(acceptedLogoType("image/jpeg"), true);
assert.equal(acceptedLogoType("image/jpeg; charset=binary"), true);
assert.equal(acceptedLogoType("image/gif"), true);
assert.equal(acceptedLogoType("image/webp"), false);
assert.equal(acceptedLogoType("image/svg+xml"), false);
assert.equal(acceptedLogoType("text/html"), false);
assert.equal(acceptedLogoType(null), false);

assert.equal(isAllowedLogoUrl("https://green-cheerful-antelope-843.mypinata.cloud/ipfs/QmNrSWZ7NE3vWdDwHyD5BpVx5iTqso8YG6EE2GL2uz7G4W"), true);
assert.equal(isAllowedLogoUrl("https://gateway.pinata.cloud/ipfs/QmNrSWZ7NE3vWdDwHyD5BpVx5iTqso8YG6EE2GL2uz7G4W"), true);
assert.equal(isAllowedLogoUrl("http://green-cheerful-antelope-843.mypinata.cloud/ipfs/Qm1"), false);
assert.equal(isAllowedLogoUrl("https://example.com/ipfs/Qm1"), false);
assert.equal(isAllowedLogoUrl("https://evilmypinata.cloud/ipfs/Qm1"), false);
assert.equal(isAllowedLogoUrl("https://mypinata.cloud/ipfs/Qm1"), false);
assert.equal(isAllowedLogoUrl("https://x.mypinata.cloud.evil.com/ipfs/Qm1"), false);
assert.equal(isAllowedLogoUrl("https://x.mypinata.cloud/other/Qm1"), false);
assert.equal(isAllowedLogoUrl("https://169.254.169.254/x"), false);
assert.equal(isAllowedLogoUrl("https://localhost/x"), false);
assert.equal(isAllowedLogoUrl("not a url"), false);

const bytes = (...n: number[]) => Uint8Array.from(n);
assert.equal(sniffImageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a)), "image/png");
assert.equal(sniffImageType(bytes(0xff, 0xd8, 0xff, 0xe0)), "image/jpeg");
assert.equal(sniffImageType(bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61)), "image/gif");
assert.equal(sniffImageType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ")), null);
assert.equal(sniffImageType(new TextEncoder().encode("<!doctype html><html>")), null);
assert.equal(sniffImageType(new Uint8Array(0)), null);

// imageDimensions: PNG IHDR (big-endian at 16-23), GIF logical screen (little-endian at 6-9), JPEG SOF, else null.
const png = new Uint8Array(24);
png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 64, 0, 0, 0, 32]);
assert.deepEqual(imageDimensions(png), { width: 64, height: 32 });
assert.equal(imageDimensions(png.slice(0, 20)), null);
const gif = bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xf0, 0x00, 0, 0); // 320 x 240
assert.deepEqual(imageDimensions(gif), { width: 320, height: 240 });
// SOI, an APP0 segment to skip, a DHT (C4) that must not be read as a frame, then SOF0: 480 x 640.
const jpeg = bytes(
  0xff, 0xd8,
  0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46,
  0xff, 0xc4, 0x00, 0x03, 0x00,
  0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x80, 0x01, 0xe0, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
);
assert.deepEqual(imageDimensions(jpeg), { width: 480, height: 640 });
assert.deepEqual(imageDimensions(bytes(0xff, 0xd8, 0xff, 0xc2, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x20)), { width: 32, height: 16 }); // progressive SOF2
assert.equal(imageDimensions(bytes(0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0, 0)), null); // scan before any frame header
assert.equal(imageDimensions(bytes(0xff, 0xd8, 0xff)), null);
assert.equal(imageDimensions(new TextEncoder().encode("not an image at all, just text")), null);
assert.equal(imageDimensions(new Uint8Array(0)), null);
console.log("ogLogo: all ok");
