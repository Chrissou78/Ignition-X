/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        bg: "#06120a",
        "bg-2": "#0a1c10",
        panel: "#0e2415",
        "panel-2": "#12301c",
        green: "#2f6b39",
        "green-lite": "#5aa869",
        gold: "#e6b83f",
        "gold-lite": "#f8e6a0",
        "gold-deep": "#a9791f",
        cream: "#f4ecd6",
        ink: "#e9f2e4",
        muted: "#a9c1a5",
        line: "rgba(230,184,63,0.18)",
      },
      backgroundImage: {
        "grad-gold": "linear-gradient(135deg, #f8e6a0, #e6b83f 45%, #a9791f)",
        "grad-panel": "linear-gradient(180deg, #0e2415, #12301c)",
      },
      fontFamily: {
        display: ["Cinzel", "serif"],
        body: ["Inter", "system-ui", "sans-serif"],
        mono: ["Space Grotesk", "monospace"],
      },
      borderRadius: {
        panel: "18px",
      },
      boxShadow: {
        panel: "0 30px 60px -25px rgba(0,0,0,0.75)",
        goldGlow: "0 10px 30px -8px rgba(230,184,63,0.5)",
      },
    },
  },
  plugins: [],
};
