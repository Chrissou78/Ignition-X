import "dotenv/config";
import { defineConfig } from "hardhat/config";
import hardhatToolboxMochaEthers from "@nomicfoundation/hardhat-toolbox-mocha-ethers";
import hardhatContractSizer from "@solidstate/hardhat-contract-sizer";

// V2 is its own Hardhat project (not part of the repo-root one) so that adding
// the 0.8.26 compiler and the Uniswap V4 packages can never change a single
// byte of V1's build output, metadata hashes included.
export default defineConfig({
  plugins: [hardhatToolboxMochaEthers, hardhatContractSizer],
  contractSizer: {
    strict: true,
    runOnCompile: false,
  },
  solidity: {
    // Hardhat does not build npm dependencies on its own; these are the V4
    // contracts the V2 tests deploy for real (a mock PoolManager would hide
    // exactly the hook-permission and delta-accounting bugs we care about).
    npmFilesToBuild: [
      "@uniswap/v4-core/src/PoolManager.sol",
      "@uniswap/v4-core/src/test/PoolSwapTest.sol",
      "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol",
    ],
    profiles: {
      default: {
        compilers: [
          // V2 contracts and the Uniswap V4 core.
          {
            version: "0.8.26",
            settings: {
              optimizer: { enabled: true, runs: 200 },
              viaIR: true,
              evmVersion: "cancun",
            },
          },
          // LaunchToken.sol is copied verbatim from V1 and keeps V1's exact
          // compiler settings, so its bytecode matches what V1 deploys.
          {
            version: "0.8.24",
            settings: {
              optimizer: { enabled: true, runs: 200 },
              viaIR: true,
              evmVersion: "cancun",
            },
          },
        ],
      },
    },
  },
});
