/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      // Steel identity, taken from the logo: a charcoal circuit board, a
      // brushed-steel ring, and green only where the logo glows (the X).
      // The site used to be green end to end — panels, borders, background —
      // which is what "full green" meant. Now the surfaces are steel and green
      // is a signal: actions, live/active state, and gains.
      colors: {
        bg: "#0A0D11",
        "bg-2": "#0E1115",
        panel: "#12161B",
        "panel-2": "#181D23",
        raise: "#232A31",
        // The logo's X glow (#5FFA88 core, #30B060 falloff), one step down
        // from the core so body-size text stays readable on charcoal.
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
        burn: "#FF8A3D",
        line: "#2A3138",
      },
      backgroundImage: {
        // Polished chrome — the same banding as the logo's ring.
        "grad-gold": "linear-gradient(180deg, #F4F7F9 0%, #C9D0D6 45%, #8B949C 56%, #DDE2E6 100%)",
        "grad-chrome": "linear-gradient(180deg, #F4F7F9 0%, #C9D0D6 45%, #8B949C 56%, #DDE2E6 100%)",
        "grad-green": "linear-gradient(180deg, #8FF5BA, #2FBF6E)",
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
        breathe: "breathe 3.6s ease-in-out infinite",
        risein: "risein .7s ease-out forwards",
      },
    },
  },
  plugins: [],
};
