import merge from "lodash.merge";
import { darkTheme, Theme } from "@rainbow-me/rainbowkit";

export const rhWalletTheme: Theme = merge(darkTheme(), {
  colors: {
    accentColor: "#00E676",
    accentColorForeground: "#04160C",
    connectButtonBackground: "#0B1017",
    connectButtonInnerBackground: "#10171F",
    connectButtonText: "#00E676",
    connectionIndicator: "#00E676",
    modalBackground: "#04060A",
    modalBackdrop: "rgba(4, 6, 10, 0.85)",
    modalBorder: "#1D2A36",
    modalText: "#F1F8F4",
    modalTextDim: "#7C9088",
    modalTextSecondary: "#AFC1B9",
    profileForeground: "#0B1017",
    profileAction: "#10171F",
    profileActionHover: "#16202B",
    closeButton: "#00E676",
    closeButtonBackground: "#0B1017",
    generalBorder: "#1D2A36",
    selectedOptionBorder: "#00E676",
    actionButtonBorder: "#1D2A36",
  },
  radii: {
    modal: "16px",
    connectButton: "12px",
    actionButton: "12px",
    menuButton: "10px",
  },
} as Theme);
