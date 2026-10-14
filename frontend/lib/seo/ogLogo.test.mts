import assert from "node:assert/strict";
import { acceptedLogoType, isAllowedLogoUrl, sniffImageType } from "./ogLogo.js";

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
console.log("ogLogo: all ok");
