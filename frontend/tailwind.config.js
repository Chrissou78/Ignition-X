/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      // Steel identity, taken from the Ignition X logo: chrome lettering on a
      // charcoal ground, lit by an electric-blue engine flame. Steel is the
      // surface, blue ("ignite") is the brand accent — highlights, glows,
      // badges, focus, live state — and green/red are left to mean one thing
      // only: up/buy/gain/success and down/sell/error.
      colors: {
        bg: "#0A0D11",
        "bg-2": "#0E1115",
        panel: "#12161B",
        "panel-2": "#181D23",
        raise: "#232A31",
        // The electric blue of the logo's engine flame and under-lights,
        // sampled from ignitionx-banner.webp: flame #0F58B6 (mid) -> #2BA3EC /
        // #3BADFB (bright) -> #62D9FF / #90E4FF (white-hot core). "ignite" is
        // the bright flame, nudged a touch more saturated so body-size text
        // holds on charcoal (~7:1 on bg); "lite" is the core, "deep" the
        // falloff.
        ignite: "#3AA8FF",
        "ignite-lite": "#8FDCFF",
        "ignite-deep": "#1462C8",
        // Semantic only: price up, buy, gains, success. Not a brand colour.
        green: "#46E08A",
        "green-lite": "#8FF5BA",
        "green-deep": "#1F9E5A",
        // The second accent. Kept under the "gold" names because ~15
        // components use them for a distinct shade (bonding bars, fee-split
        // bars, the gold button), and those now read as the logo's steel ring.
        gold: "#AEB6BD",
        "gold-lite": "#E3E8EC",
        "gold-deep": "#5F6870",
        // Awards keep real metal colours: the "gold" token above is the steel
        // accent now, which left the leaderboard's first place looking silver.
        "award-gold": "#E9B949",
        "award-silver": "#C9D0D6",
        "award-bronze": "#CD7F32",
        steel: "#8B949C",
        silver: "#C9D0D6",
        chrome: "#E3E8EC",
        cream: "#E6EAED",
        ink: "#E6EAED",
        muted: "#8B949C",
        down: "#FF5A6E",
        burn: "#C9D0D6", // burn is silver everywhere (same as `silver`)
        line: "#2A3138",
      },
      backgroundImage: {
        // Polished chrome — the same banding as the logo's ring.
        "grad-gold": "linear-gradient(180deg, #F4F7F9 0%, #C9D0D6 45%, #8B949C 56%, #DDE2E6 100%)",
        "grad-chrome": "linear-gradient(180deg, #F4F7F9 0%, #C9D0D6 45%, #8B949C 56%, #DDE2E6 100%)",
        "grad-green": "linear-gradient(180deg, #8FF5BA, #2FBF6E)",
        // The flame, core to falloff.
        "grad-ignite": "linear-gradient(180deg, #A6E6FF 0%, #3AA8FF 55%, #1462C8 100%)",
        // Slightly translucent so the circuit board reads through panels.
        "grad-panel": "linear-gradient(160deg, rgba(26,31,38,.92), rgba(15,18,23,.92))",
        "grad-metal":
          "linear-gradient(135deg, #2A3138 0%, #5F6870 22%, #AEB6BD 45%, #E3E8EC 52%, #AEB6BD 60%, #5F6870 78%, #2A3138 100%)",
      },
      fontFamily: {
        display: ["var(--font-display)", '"Space Grotesk"', "Inter", "-apple-system", "system-ui", "sans-serif"],
        body: ["Inter", "-apple-system", "system-ui", "sans-serif"],
        mono: ["ui-monospace", '"SF Mono"', "Menlo", "Consolas", "monospace"],
      },
      borderRadius: {
        panel: "22px",
      },
      boxShadow: {
        panel: "0 24px 50px -30px rgba(0,0,0,.95)",
        goldGlow: "0 0 30px -8px rgba(201,208,214,.30)",
        greenGlow: "0 0 30px -8px rgba(70,224,138,.50)",
        // The light the flame throws on the steel around it.
        igniteGlow: "0 0 30px -8px rgba(58,168,255,.60)",
        // Chrome sitting in that light: the primary button.
        chromeIgnite:
          "inset 0 1px 0 rgba(255,255,255,.55), 0 0 0 1px rgba(58,168,255,.18), 0 8px 26px -10px rgba(58,168,255,.65)",
        metalGloss:
          "inset 0 1px 0 rgba(255,255,255,.35), inset 0 -8px 14px rgba(0,0,0,.35), 0 0 24px -6px rgba(201,208,214,.30)",
      },
      keyframes: {
        ticker: {
          to: { transform: "translateX(-50%)" },
        },
        breathe: {
          "0%, 100%": { opacity: 0.6, transform: "scale(1)" },
          "50%": { opacity: 1, transform: "scale(1.06)" },
        },
        risein: {
          from: { opacity: 0, transform: "translateY(20px)" },
          to: { opacity: 1, transform: "none" },
        },
      },
      animation: {
        ticker: "ticker 32s linear infinite",
        // Same loop as the ticker, slower: the home page trending strip.
        trending: "ticker 60s linear infinite",
        breathe: "breathe 3.6s ease-in-out infinite",
        risein: "risein .7s ease-out forwards",
      },
    },
  },
  plugins: [],
};
