import assert from "node:assert/strict";
import { acceptedLogoType } from "./ogLogo.js";

assert.equal(acceptedLogoType("image/png"), true);
assert.equal(acceptedLogoType("image/jpeg"), true);
assert.equal(acceptedLogoType("image/jpeg; charset=binary"), true);
assert.equal(acceptedLogoType("image/gif"), true);
assert.equal(acceptedLogoType("image/webp"), false);
assert.equal(acceptedLogoType("image/svg+xml"), false);
assert.equal(acceptedLogoType("text/html"), false);
assert.equal(acceptedLogoType(null), false);
console.log("ogLogo: all ok");
