import {
  getWalletConnectConnector,
  type Wallet,
  type RainbowKitWalletConnectParameters,
} from "@rainbow-me/rainbowkit";

export interface RobinhoodWalletOptions {
  projectId: string;
  walletConnectParameters?: RainbowKitWalletConnectParameters;
}

export const robinhoodWallet = ({
  projectId,
  walletConnectParameters,
}: RobinhoodWalletOptions): Wallet => ({
  id: "robinhood",
  name: "Robinhood Wallet",
  iconUrl: "data:image/svg+xml;utf8," + encodeURIComponent(`
    <svg width="96" height="96" viewBox="0 0 96 96" xmlns="http://www.w3.org/2000/svg">
      <rect width="96" height="96" rx="24" fill="#00C805"/>
      <path d="M28 68 L48 24 L68 68 L54 68 L48 54 L42 68 Z" fill="#06110B"/>
    </svg>
  `),
  iconBackground: "#00C805",
  downloadUrls: {
    android: "https://play.google.com/store/apps/details?id=com.robinhood.gateway",
    ios: "https://apps.apple.com/us/app/robinhood-wallet-swap-crypto/id1634080733",
    mobile: "https://robinhood.com/us/en/support/robinhood-wallet-home/",
  },
  mobile: { getUri: (uri: string) => uri },
  qrCode: { getUri: (uri: string) => uri },
  createConnector: getWalletConnectConnector({ projectId, walletConnectParameters }),
});
