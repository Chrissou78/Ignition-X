/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingRoot: __dirname,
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
