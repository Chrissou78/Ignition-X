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
    return [
      {
        // Applies to every route in the app.
        source: "/:path*",
        headers: [
          {
            // Blocks the app from being iframed by any other origin —
            // primary clickjacking defense for a page that triggers wallet
            // signatures and on-chain transactions.
            key: "X-Frame-Options",
            value: "DENY",
          },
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
          {
            // Belt-and-suspenders alongside X-Frame-Options for browsers
            // that prioritize CSP's frame-ancestors over the older header.
            // Adjust connect-src/img-src to match your actual RPC
            // endpoints, Supabase URL, and IPFS/CDN hosts.
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "frame-ancestors 'none'",
              "img-src 'self' https: data: blob:",
              "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
              // @solana/wallet-adapter-react-ui's own stylesheet @imports a
              // Google Fonts CSS file (fonts.googleapis.com), which in turn
              // references the actual .woff2 files from fonts.gstatic.com —
              // both need an explicit allowance or the browser blocks them.
              "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
              "connect-src 'self' https: wss:",
              "font-src 'self' data: https://fonts.gstatic.com",
            ].join("; "),
          },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
