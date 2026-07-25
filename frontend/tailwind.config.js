/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        bg: "#030C07",
        "bg-2": "#071510",
        panel: "#05130C",
        "panel-2": "#0D1F16",
        raise: "#14332A",
        green: "#66A983",
        "green-lite": "#8FD4A8",
        "green-deep": "#357153",
        // Monochrome jade identity — no second brand hue. These keep the
        // "gold" token names (touched by ~15 components for a distinct
        // accent shade) but resolve to darker/lighter steps of the same
        // green family instead of an actual second color.
        gold: "#478A66",
        "gold-lite": "#6BB88D",
        "gold-deep": "#28523C",
        cream: "#F1F7F3",
        ink: "#F1F7F3",
        muted: "#8D9D92",
        down: "#FF5A6E",
        burn: "#FF8A3D",
        line: "#28523C",
      },
      backgroundImage: {
        "grad-gold": "linear-gradient(180deg, #8FD4A8, #478A66)",
        "grad-green": "linear-gradient(180deg, #6BB88D, #357153)",
        "grad-panel": "linear-gradient(160deg, #0D1F16, #05130C)",
        "grad-metal":
          "linear-gradient(135deg, #103B31 0%, #2B795C 22%, #6BB88D 45%, #8FD4A8 52%, #6BB88D 60%, #2B795C 78%, #103B31 100%)",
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
        goldGlow: "0 0 30px -8px rgba(71,138,102,.45)",
        greenGlow: "0 0 30px -8px rgba(102,169,131,.55)",
        metalGloss:
          "inset 0 1px 0 rgba(255,255,255,.25), inset 0 -8px 14px rgba(0,0,0,.35), 0 0 24px -6px rgba(102,169,131,.5)",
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
