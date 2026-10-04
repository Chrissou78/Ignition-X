import merge from "lodash.merge";
import { darkTheme, Theme } from "@rainbow-me/rainbowkit";

export const rhWalletTheme: Theme = merge(darkTheme(), {
  colors: {
    accentColor: "#66A983",
    accentColorForeground: "#04160C",
    connectButtonBackground: "#05130C",
    connectButtonInnerBackground: "#0D1F16",
    connectButtonText: "#66A983",
    connectionIndicator: "#66A983",
    modalBackground: "#030C07",
    modalBackdrop: "rgba(3, 12, 7, 0.85)",
    modalBorder: "#28523C",
    modalText: "#F1F7F3",
    modalTextDim: "#8D9D92",
    modalTextSecondary: "#AFC1B9",
    profileForeground: "#05130C",
    profileAction: "#0D1F16",
    profileActionHover: "#14332A",
    closeButton: "#66A983",
    closeButtonBackground: "#05130C",
    generalBorder: "#28523C",
    selectedOptionBorder: "#66A983",
    actionButtonBorder: "#28523C",
  },
  radii: {
    modal: "16px",
    connectButton: "12px",
    actionButton: "12px",
    menuButton: "10px",
  },
} as Theme);
