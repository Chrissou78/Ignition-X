import "dotenv/config";
import { defineConfig, configVariable } from "hardhat/config";
import hardhatToolboxMochaEthers from "@nomicfoundation/hardhat-toolbox-mocha-ethers";
import hardhatVerify from "@nomicfoundation/hardhat-verify";
import hardhatContractSizer from "@solidstate/hardhat-contract-sizer";

// V1 files with a caret pragma (^0.8.19 / ^0.8.24) would otherwise be picked up
// by the 0.8.26 compiler that V2 needs, which silently changes V1's deployed
// bytecode. These overrides pin each one to the exact 0.8.24 settings V1 has
// always used, so adding 0.8.26 never moves a V1 compiler output.
const v1Settings = {
  version: "0.8.24",
  settings: {
    optimizer: { enabled: true, runs: 200 },
    viaIR: true,
    evmVersion: "cancun",
  },
};
const v1CaretPragmaOverrides = {
  "contracts/DisperseFee.sol": v1Settings,
  "contracts/LiquidityFeeRouter.sol": v1Settings,
  "contracts/PlatformFeeRouterV2.sol": v1Settings,
};

export default defineConfig({
  plugins: [hardhatToolboxMochaEthers, hardhatVerify, hardhatContractSizer],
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
          {
            version: "0.8.24",
            settings: {
              optimizer: { enabled: true, runs: 200 },
              viaIR: true,
              // OpenZeppelin 5.6.1's Strings.sol (pulled in by ERC721Upgradeable,
              // used by the new NFT launchpad contracts) now depends on
              // Bytes.sol, which uses the `mcopy` opcode — only valid from the
              // Cancun hardfork onward. Cancun activated on Ethereum mainnet in
              // March 2024; any EVM chain deployed since then (including
              // Robinhood Chain) should support it. This doesn't change any
              // already-deployed bytecode, only future compiles/deploys.
              evmVersion: "cancun",
            },
          },
          {
            version: "0.7.6",
            settings: {
              optimizer: { enabled: true, runs: 200 },
            },
          },
          // V2 (contracts/v2) and the Uniswap V4 core pin 0.8.26; it is a
          // separate entry so V1's 0.8.24 output stays byte-identical.
          {
            version: "0.8.26",
            settings: {
              optimizer: { enabled: true, runs: 200 },
              viaIR: true,
              evmVersion: "cancun",
            },
          },
        ],
        overrides: v1CaretPragmaOverrides,
      },
      production: {
        compilers: [
          {
            version: "0.8.24",
            settings: {
              optimizer: { enabled: true, runs: 200 },
              viaIR: true,
              // OpenZeppelin 5.6.1's Strings.sol (pulled in by ERC721Upgradeable,
              // used by the new NFT launchpad contracts) now depends on
              // Bytes.sol, which uses the `mcopy` opcode — only valid from the
              // Cancun hardfork onward. Cancun activated on Ethereum mainnet in
              // March 2024; any EVM chain deployed since then (including
              // Robinhood Chain) should support it. This doesn't change any
              // already-deployed bytecode, only future compiles/deploys.
              evmVersion: "cancun",
            },
          },
          {
            version: "0.7.6",
            settings: {
              optimizer: { enabled: true, runs: 200 },
            },
          },
          // V2 (contracts/v2) and the Uniswap V4 core pin 0.8.26; it is a
          // separate entry so V1's 0.8.24 output stays byte-identical.
          {
            version: "0.8.26",
            settings: {
              optimizer: { enabled: true, runs: 200 },
              viaIR: true,
              evmVersion: "cancun",
            },
          },
        ],
        overrides: v1CaretPragmaOverrides,
      },
    },
  },
  networks: {
    robinhoodTestnet: {
      type: "http",
      chainType: "l1",
      url: configVariable("RH_TESTNET_RPC_URL"),
      accounts: [configVariable("PRIVATE_KEY")],
      chainId: 46630,
    },
    robinhood: {
      type: "http",
      chainType: "l1",
      url: configVariable("RH_MAINNET_RPC_URL"),
      accounts: [configVariable("MAINNET_PRIVATE_KEY")],
      chainId: 4663,
    },
  },
  chainDescriptors: {
    4663: {
      name: "Robinhood Chain",
      blockExplorers: {
        blockscout: {
          name: "Robinhood Chain Explorer",
          url: "https://robinhoodchain.blockscout.com",
          apiUrl: "https://robinhoodchain.blockscout.com/api",
        },
      },
    },
    // Was missing entirely — hardhat-verify has no idea chain 46630 exists
    // without this, so `npx hardhat verify --network robinhoodTestnet`
    // always fell through to Sourcify only ("network ... is not supported"
    // from both Etherscan and Blockscout verifiers). URL matches
    // indexer/src/config/chains.ts's own explorerUrl for this chain.
    46630: {
      name: "Robinhood Chain Testnet",
      blockExplorers: {
        blockscout: {
          name: "Robinhood Chain Testnet Explorer",
          url: "https://explorer.testnet.chain.robinhood.com",
          apiUrl: "https://explorer.testnet.chain.robinhood.com/api",
        },
      },
    },
  },
});
