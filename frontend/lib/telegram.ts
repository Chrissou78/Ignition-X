"use client";

import { useEffect, useState } from "react";

// Minimal surface of Telegram's WebApp SDK this app actually touches —
// the real object has far more (haptics, cloud storage, main button, ...),
// deliberately not typed here since nothing else is used yet.
interface TelegramWebApp {
  initData: string;
  ready: () => void;
  expand: () => void;
  colorScheme: "light" | "dark";
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

// `window.Telegram.WebApp` exists once telegram-web-app.js loads regardless
// of context — `initData` is what's actually empty outside a real Telegram
// launch (it's the signed launch payload Telegram itself provides), so that's
// the field to check, not just object presence.
export function useTelegramWebApp(): { isTelegram: boolean } {
  const [isTelegram, setIsTelegram] = useState(false);

  useEffect(() => {
    const webApp = window.Telegram?.WebApp;
    if (!webApp?.initData) return;
    webApp.ready();
    webApp.expand();
    setIsTelegram(true);
  }, []);

  return { isTelegram };
}
