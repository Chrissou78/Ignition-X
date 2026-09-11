/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingRoot: __dirname,

  // Serve launch logos and banners through Next's image optimizer instead of
  // straight from the IPFS gateway.
  //
  // Every <Image> in the app passed `unoptimized`, which makes it a plain <img>
  // pointing at Pinata — so the gateway was re-fetched on every card, every
  // page, every navigation, with only whatever caching it chose to send back.
  // Routed through /_next/image, Next fetches each one ONCE, keeps it on disk,
  // and serves it with its own long Cache-Control.
  //
  // The TTL is deliberately a year. An IPFS URL is content-addressed: the CID
  // IS the hash of the bytes, so the image at a given URL can never change.
  // There is nothing to revalidate, and a short TTL would only re-fetch bytes
  // already known to be identical. A new image means a new CID means a new URL.
  images: {
    // Pinned to the configured gateway rather than a wildcard. `remotePatterns:
    // [{ hostname: "**" }]` would turn this server into an open image proxy:
    // anyone could pass any URL and have the VPS fetch it, cache it and serve
    // it on their behalf, at our bandwidth and from our IP. All live launch
    // media is on this one host.
    // Wildcarded across Pinata's gateway domain rather than read from
    // PINATA_GATEWAY: next.config.js is evaluated at BUILD time, so an env var
    // that is present at runtime but not during `npm run build` would silently
    // produce a config that rejects every real image. The pattern still scopes
    // this to Pinata — `hostname: "**"` would make the server an open image
    // proxy, fetching and serving arbitrary URLs on anyone's behalf at our
    // bandwidth and from our IP.
    remotePatterns: [
      { protocol: "https", hostname: "**.mypinata.cloud", pathname: "/ipfs/**" },
      { protocol: "https", hostname: "gateway.pinata.cloud", pathname: "/ipfs/**" },
    ],
    minimumCacheTTL: 31536000,
    formats: ["image/avif", "image/webp"],
  },
  webpack: (config) => {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      "@react-native-async-storage/async-storage": false,
      "pino-pretty": false,
      "@x402/evm/upto/client": false,
      "@x402/evm/exact/client": false,
      "@x402/evm": false,
      "@x402/core/client": false,
      "@x402/svm/exact/client": false,
    };
    return config;
  },
  async headers() {
    // X-Frame-Options and Content-Security-Policy are NOT set here — they're
    // set in middleware.ts instead, conditionally per-request (strict DENY/
    // 'none' everywhere except the swap route, which needs a narrower
    // Telegram-Mini-App exception). This config's `source` matching only
    // supports path-to-regexp's `:param(regex)` syntax, not a bare
    // negative-lookahead "everything except swap" pattern — two header
    // blocks here that both matched the swap route each contributed their
    // own Content-Security-Policy header, and browsers INTERSECT multiple
    // CSP headers for the same directive (strictest wins), so the
    // swap-specific exception silently never took effect. Setting it once,
    // per-request, with plain JS conditionals in middleware has no
    // equivalent ambiguity.
    return [
      {
        // Applies to every route in the app.
        source: "/:path*",
        headers: [
          {
            // Prevents browsers from MIME-sniffing responses into an
            // executable type (e.g. treating an uploaded "image" as HTML/JS).
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            // Legacy XSS filter header. Modern browsers ignore it in favor
            // of CSP, but costs nothing to set for older clients.
            key: "X-XSS-Protection",
            value: "1; mode=block",
          },
          {
            // Don't leak the full referring URL (which may contain
            // wallet addresses or tokens in query params) to third parties.
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            // Restrict powerful browser APIs this app has no legitimate
            // use for. Trim/extend this list to match what you actually use.
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=()",
          },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
