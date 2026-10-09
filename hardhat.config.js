import "dotenv/config";
import { defineConfig, configVariable } from "hardhat/config";
import hardhatToolboxMochaEthers from "@nomicfoundation/hardhat-toolbox-mocha-ethers";
import hardhatVerify from "@nomicfoundation/hardhat-verify";
import hardhatContractSizer from "@solidstate/hardhat-contract-sizer";

export default defineConfig({
  plugins: [hardhatToolboxMochaEthers, hardhatVerify, hardhatContractSizer],
  // Mainnet has two explorers: Blockscout (chain descriptor below, no key) and the official Etherscan one,
  // robin.etherscan.io, via Etherscan's multichain API and one ETHERSCAN_API_KEY.
  verify: {
    blockscout: { enabled: true },
    etherscan: { apiKey: configVariable("ETHERSCAN_API_KEY") },
  },
  contractSizer: {
    strict: true,
    runOnCompile: false,
  },
  solidity: {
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
        ],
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
        ],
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
