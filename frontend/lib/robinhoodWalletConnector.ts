// Robinhood Wallet as its own named/branded entry in the RainbowKit connect
// modal, instead of users having to go through the generic "WalletConnect"
// option and search for it there.
//
// Robinhood doesn't publish an official RainbowKit wallet package or a
// documented deep-link URI scheme (confirmed via their own support docs —
// https://robinhood.com/us/en/support/articles/connect-to-dapps/ — which
// only says Robinhood Wallet supports "WalletConnect", with no technical
// integration doc beyond that). So this is a *shortcut*, not a separate
// protocol integration: it reuses RainbowKit's own WalletConnect connector
// (getWalletConnectConnector) verbatim — same QR/relay/session flow as the
// existing generic "WalletConnect" entry — just under a Robinhood-branded
// name/icon in the "Popular" group, since Robinhood Wallet is the flagship
// wallet for the chain HoodXchange itself is deployed on. Clicking it opens
// the exact same WalletConnect modal a user would land on by picking
// "WalletConnect" and searching for Robinhood Wallet themselves; this just
// saves that extra step and gives it top billing.
//
// If Robinhood ever publishes an official connector/deep-link scheme, swap
// this out for the real thing instead.
import { getWalletConnectConnector, type CreateWalletFn } from "@rainbow-me/rainbowkit";

export const robinhoodWallet: CreateWalletFn = ({ projectId, walletConnectParameters }) => ({
  id: "robinhood",
  name: "Robinhood Wallet",
  rdns: "com.robinhood",
  iconUrl: "data:image/svg+xml;utf8," + encodeURIComponent(`
    <svg width="96" height="96" viewBox="0 0 96 96" xmlns="http://www.w3.org/2000/svg">
      <rect width="96" height="96" rx="24" fill="#00C805"/>
      <path d="M28 68 L48 24 L68 68 L54 68 L48 54 L42 68 Z" fill="#04160C"/>
    </svg>
  `),
  iconBackground: "#00C805",
  downloadUrls: {
    android: "https://play.google.com/store/apps/details?id=com.robinhood.gateway",
    ios: "https://apps.apple.com/us/app/robinhood-wallet-swap-crypto/id1634080733",
    mobile: "https://robinhood.com/us/en/support/robinhood-wallet-home/",
  },
  createConnector: getWalletConnectConnector({ projectId, walletConnectParameters }),
});
