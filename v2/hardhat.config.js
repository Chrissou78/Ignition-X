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
  // EDR cannot execute on a forked Robinhood Chain block without knowing its hardfork ("No known
  // hardfork for execution on historical block"), so the chain is declared as a generic chain that has
  // been on Cancun since genesis, which is what its Nitro EVM implements.
  chainDescriptors: {
    4663: {
      name: "Robinhood Chain",
      chainType: "generic",
      hardforkHistory: { cancun: { blockNumber: 0 } },
      blockExplorers: {
        blockscout: {
          name: "Robinhood Chain Explorer",
          url: "https://robinhoodchain.blockscout.com",
          apiUrl: "https://robinhoodchain.blockscout.com/api",
        },
      },
    },
  },
  networks: {
    // A local fork of Robinhood Chain mainnet for test/fork: the real PoolManager, Universal Routers,
    // V4Quoter and USDG, with every transaction mined locally and nothing ever sent to the chain.
    // chainId is set because EDR would otherwise report 31337.
    //
    // The block is pinned so the fork tests are reproducible. The public RPC is a pruned node that only
    // serves state for roughly the last 6,200 blocks (10 to 17 minutes at this chain's block rate), so
    // a pinned block is only fetchable briefly; EDR then keeps every response it fetched for a pinned
    // block in cache/edr-fork-cache, and later runs on the same machine replay from there. On a fresh
    // checkout (or after a test starts touching new state) set RH_FORK_BLOCK to a block from the last
    // few minutes, or move this pin forward.
    rhfork: {
      type: "edr-simulated",
      chainType: "generic",
      hardfork: "cancun",
      chainId: 4663,
      forking: {
        url: "https://rpc.mainnet.chain.robinhood.com",
        blockNumber: process.env.RH_FORK_BLOCK ? Number(process.env.RH_FORK_BLOCK) : 78642811,
      },
    },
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
