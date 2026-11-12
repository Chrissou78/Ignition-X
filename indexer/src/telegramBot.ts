// Telegram Mini App launcher bot — deliberately thin. It doesn't talk to
// LI.FI, wallets, or quotes at all; its only job is opening the real swap
// page (frontend/app/[chain]/swap/page.tsx) as a Telegram Web App button.
// Wallet connection and signing happen entirely inside that page, exactly
// as they do on the normal website — WalletConnect deep-links out to the
// user's own wallet app to sign, same flow, just launched from Telegram's
// webview instead of a browser tab. No custody, no separate wallet logic
// here or ever: this bot never holds keys or touches funds.
//
// The swap page only accepts being framed by Telegram's own domains when
// running at its normal route (see frontend/next.config.js's CSP
// frame-ancestors carve-out, scoped to exactly this one path).
import "dotenv/config";
import { Bot, InlineKeyboard } from "grammy";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const SWAP_APP_URL = process.env.TELEGRAM_SWAP_APP_URL ?? "https://bridge.ignition-x.com";

if (!BOT_TOKEN) {
  console.error(
    "[telegramBot] TELEGRAM_BOT_TOKEN is not set — register a bot with @BotFather " +
      "in Telegram (/newbot) and set TELEGRAM_BOT_TOKEN in indexer/.env before running this."
  );
  process.exit(1);
}

const bot = new Bot(BOT_TOKEN);

bot.command("start", async (ctx) => {
  const keyboard = new InlineKeyboard().webApp("Open Bridge", SWAP_APP_URL);
  await ctx.reply(
    "Swap any token, cross-chain (EVM, Solana, Sui) — straight from Telegram. " +
      "Tap below to open it; connecting and signing works exactly like the website, " +
      "your wallet app just opens to confirm.",
    { reply_markup: keyboard }
  );
});

bot.command("swap", async (ctx) => {
  const keyboard = new InlineKeyboard().webApp("Open Bridge", SWAP_APP_URL);
  await ctx.reply("Open the swap:", { reply_markup: keyboard });
});

bot.catch((err) => {
  console.error("[telegramBot] unhandled error:", err.error);
});

console.log(`[telegramBot] starting, opening Mini App at ${SWAP_APP_URL}`);
bot.start();
