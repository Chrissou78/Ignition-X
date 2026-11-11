import "dotenv/config";
import { configVariable, defineConfig } from "hardhat/config";
import hardhatToolboxMochaEthers from "@nomicfoundation/hardhat-toolbox-mocha-ethers";
import hardhatVerify from "@nomicfoundation/hardhat-verify";
import hardhatContractSizer from "@solidstate/hardhat-contract-sizer";

// The compilers for every build profile.
const COMPILERS = [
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
];

// V2 is its own Hardhat project (not part of the repo-root one) so that adding
// the 0.8.26 compiler and the Uniswap V4 packages can never change a single
// byte of V1's build output, metadata hashes included.
export default defineConfig({
  plugins: [hardhatToolboxMochaEthers, hardhatVerify, hardhatContractSizer],
  // Robinhood Chain has two explorers: Blockscout (its chain descriptor below, no API key) and the official
  // Etherscan one, robin.etherscan.io, reached through Etherscan's multichain API with one ETHERSCAN_API_KEY
  // (hardhat-verify finds chain 4663 in Etherscan's chain list). Sourcify stays on as a third record.
  verify: {
    blockscout: { enabled: true },
    etherscan: { apiKey: configVariable("ETHERSCAN_API_KEY") },
  },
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
    // Elysium (Kinetiq's Hyperliquid L2, gas in HYPE), an Arbitrum Orbit chain like Robinhood Chain. Its explorer's
    // API is unconfirmed; Sourcify (which supports 99901) is the verification that is known to work.
    99901: {
      name: "Elysium",
      chainType: "generic",
      hardforkHistory: { cancun: { blockNumber: 0 } },
      blockExplorers: {
        blockscout: {
          name: "Elysium Explorer",
          url: "https://elysium.kinetiq.xyz/explorer",
          apiUrl: "https://elysium.kinetiq.xyz/explorer/api",
        },
      },
    },
  },
  // Chain-specific addresses for a deployment live in scripts/chains.ts; a chain added there also needs
  // its network below and its descriptor above (for verification), and a test checks the explorer URLs
  // agree.
  networks: {
    // Robinhood Chain mainnet, with the same variable names as the repo-root project. Nothing in V2 sends
    // a transaction here by accident: scripts/deploy.ts refuses any live network without
    // CONFIRM_MAINNET=yes, and the tests never select it.
    robinhood: {
      type: "http",
      chainType: "generic",
      chainId: 4663,
      url: configVariable("RH_MAINNET_RPC_URL"),
      accounts: [configVariable("MAINNET_PRIVATE_KEY")],
    },
    // Elysium mainnet, with its own variables: the deployer there is a fresh EOA funded in HYPE. Like the
    // Robinhood network, nothing is sent without CONFIRM_MAINNET=yes.
    elysium: {
      type: "http",
      chainType: "generic",
      chainId: 99901,
      url: configVariable("ELYSIUM_RPC_URL"),
      accounts: [configVariable("ELYSIUM_PRIVATE_KEY")],
    },
    // A local fork of Elysium for the rehearsal. Nothing is sent to the chain.
    elyfork: {
      type: "edr-simulated",
      chainType: "generic",
      hardfork: "cancun",
      chainId: 99901,
      forking: {
        url: "https://rpc.elysium.kinetiq.xyz",
        ...(process.env.ELY_FORK_BLOCK ? { blockNumber: Number(process.env.ELY_FORK_BLOCK) } : {}),
      },
    },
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
        blockNumber: process.env.RH_FORK_BLOCK ? Number(process.env.RH_FORK_BLOCK) : 78889237,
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
      default: { compilers: COMPILERS },
      // Deployment and verification use the production profile (hardhat-verify defaults to it). Left
      // undefined, Hardhat would derive it from `default` with the compiler versions only, dropping viaIR
      // and the EVM version, and the hook does not even compile that way ("stack too deep"). Declared
      // explicitly it differs from `default` only in Hardhat's isolated builds, which change nothing but
      // the metadata hash at the end of the bytecode.
      production: { compilers: COMPILERS },
    },
  },
});
