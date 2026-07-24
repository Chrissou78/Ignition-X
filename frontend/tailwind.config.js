/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        bg: "#04060A",
        "bg-2": "#070B10",
        panel: "#0B1017",
        "panel-2": "#10171F",
        raise: "#16202B",
        green: "#00E676",
        "green-lite": "#8CFF4A",
        "green-deep": "#00A650",
        gold: "#F5C445",
        "gold-lite": "#FFE79A",
        "gold-deep": "#B98518",
        cream: "#F1F8F4",
        ink: "#F1F8F4",
        muted: "#7C9088",
        down: "#FF5A6E",
        burn: "#FF8A3D",
        line: "#1D2A36",
      },
      backgroundImage: {
        "grad-gold": "linear-gradient(180deg, #FFEAA0, #F5C445 55%, #C9971A)",
        "grad-green": "linear-gradient(180deg, #00E676, #00A650)",
        "grad-panel": "linear-gradient(180deg, #0F1620, #0B1017)",
        "grad-metal":
          "linear-gradient(135deg, #0B1F16 0%, #163F28 22%, #3F8A56 45%, #7FD18A 52%, #3F8A56 60%, #163F28 78%, #0B1F16 100%)",
      },
      fontFamily: {
        display: ['"Arial Narrow"', '"Helvetica Neue"', "Impact", "ui-sans-serif", "system-ui", "sans-serif"],
        body: ["Inter", "-apple-system", "system-ui", "sans-serif"],
        mono: ["ui-monospace", '"SF Mono"', "Menlo", "Consolas", "monospace"],
      },
      borderRadius: {
        panel: "18px",
      },
      boxShadow: {
        panel: "0 24px 50px -30px rgba(0,0,0,.95)",
        goldGlow: "0 0 30px -8px rgba(245,196,69,.45)",
        greenGlow: "0 0 30px -8px rgba(0,230,118,.55)",
        metalGloss:
          "inset 0 1px 0 rgba(255,255,255,.25), inset 0 -8px 14px rgba(0,0,0,.35), 0 0 24px -6px rgba(0,230,118,.5)",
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
