import merge from "lodash.merge";
import { darkTheme, Theme } from "@rainbow-me/rainbowkit";

export const rhWalletTheme: Theme = merge(darkTheme(), {
  colors: {
    accentColor: "#46E08A",
    accentColorForeground: "#06110B",
    connectButtonBackground: "#12161B",
    connectButtonInnerBackground: "#181D23",
    connectButtonText: "#46E08A",
    connectionIndicator: "#46E08A",
    modalBackground: "#0A0D11",
    modalBackdrop: "rgba(10,13,17, 0.85)",
    modalBorder: "#2A3138",
    modalText: "#E6EAED",
    modalTextDim: "#8B949C",
    modalTextSecondary: "#AEB6BD",
    profileForeground: "#12161B",
    profileAction: "#181D23",
    profileActionHover: "#232A31",
    closeButton: "#AEB6BD",
    closeButtonBackground: "#12161B",
    generalBorder: "#2A3138",
    selectedOptionBorder: "#46E08A",
    actionButtonBorder: "#2A3138",
  },
  radii: {
    modal: "16px",
    connectButton: "12px",
    actionButton: "12px",
    menuButton: "10px",
  },
} as Theme);
