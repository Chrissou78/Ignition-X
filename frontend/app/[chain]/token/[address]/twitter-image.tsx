// X reads twitter:image before og:image, and the root layout sets a generic twitter image; this makes the token's
// own card win for X as well.
export { default, alt, size, contentType } from "./opengraph-image";
// Route segment config must be declared in the file itself, not re-exported.
export const runtime = "nodejs";
