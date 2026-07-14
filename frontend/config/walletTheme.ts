import merge from "lodash.merge";
import { darkTheme, Theme } from "@rainbow-me/rainbowkit";

export const rhWalletTheme: Theme = merge(darkTheme(), {
  colors: {
    accentColor: "#e6b83f",
    accentColorForeground: "#06120a",
    connectButtonBackground: "#0d1f12",
    connectButtonInnerBackground: "#12280f",
    connectButtonText: "#e6b83f",
    connectionIndicator: "#2f6b39",
    modalBackground: "#06120a",
    modalBackdrop: "rgba(6, 18, 10, 0.85)",   // 👈 added here
    modalBorder: "#2f6b39",
    modalText: "#f5e6c8",
    modalTextDim: "#9db08f",
    modalTextSecondary: "#c9d6bd",
    profileForeground: "#0d1f12",
    profileAction: "#12280f",
    profileActionHover: "#1a3a18",
    closeButton: "#e6b83f",
    closeButtonBackground: "#0d1f12",
    generalBorder: "#2f6b39",
    selectedOptionBorder: "#e6b83f",
    actionButtonBorder: "#2f6b39",
  },
  radii: {
    modal: "16px",
    connectButton: "12px",
    actionButton: "12px",
    menuButton: "10px",
  },
} as Theme);
