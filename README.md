<p align="center">
  <a href="https://ignition-x.com">
    <img src="https://github.com/Chrissou78/Ignition-X/raw/ignitionx/frontend/public/brand/ignitionx-banner-1600.webp" alt="Ignition X" width="100%">
  </a>
</p>

<h1 align="center">Ignition X</h1>

<p align="center">
  A token launchpad and exchange where liquidity is locked from the first block.
</p>

<p align="center">
  <a href="https://ignition-x.com"><b>App</b></a> ·
  <a href="https://ignition-x.com/docs"><b>User guide</b></a> ·
  <a href="https://bridge.ignition-x.com"><b>Bridge</b></a> ·
  <a href="https://x.com/IgnitionXLP"><b>X</b></a>
</p>

---

Anyone can launch a token on Ignition X in one transaction. There is no presale and no team allocation: the
whole supply goes into a Uniswap pool, trading opens immediately, and nobody can ever withdraw that launch
liquidity. The trading fees go where the creator chose at launch: to the token's stakers, to the creator, or
to buying back and burning the token.

Ignition X is live on **Robinhood Chain** and **Elysium**.

## Contents

- [What you can do](#what-you-can-do)
- [How a launch works](#how-a-launch-works)
- [Fees](#fees)
- [Security and trust](#security-and-trust)
- [Networks and contracts](#networks-and-contracts)
- [Architecture](#architecture)
- [Run it locally](#run-it-locally)
- [Tests](#tests)
- [More documentation](#more-documentation)

## What you can do

| Feature | What it does | Robinhood Chain | Elysium |
|---|---|:---:|:---:|
| **Launch** | Create a token with its own locked pool, with an optional first buy in the same transaction | ✅ | ✅ |
| **Swap** | Trade tokens, with routing across the available pools | ✅ | ✅ |
| **Bridge** | Bring funds in from other chains, routed by LI.FI | ✅ | ✅ |
| **Stake** | Stake a token to earn a share of that token's own trading fees | ✅ | ✅ |
| **Lock** | Lock tokens, all at once or in up to 60 tranches, or lock Uniswap V3 and V4 positions | ✅ | ✅ |
| **Disperse** | Send a token or the native coin to many wallets in one transaction | ✅ | ✅ |
| **Pool** | See a launch's liquidity depth, price and fee tier | ✅ | |
| **NFT launchpad** | Create a collection, mint it and trade it on the marketplace | ✅ | |
| **Leaderboard** | Rank projects and builders by on-chain activity | ✅ | |

**In development:** Probets (sports prediction markets) and real-world assets. Neither is open to the public yet.

## How a launch works

This describes V2, the current version, built on Uniswap V4. Earlier V1 launches on Uniswap V3 are still
tradeable and still supported by the site.

1. **Create.** Choose a name, ticker, images and links, the currency the token trades against, and where its fees go.
2. **Trade.** All 1,000,000,000 tokens start in a single-sided position. The price rises along that range as
   people buy.
3. **Graduate.** A launch graduates once its pool has collected 4.2 ETH of value (118 HYPE on Elysium).
   Nothing migrates: it stays the same pool, with the same locked liquidity.

**Launch options**

| Option | Details |
|---|---|
| **Trading pair** | Robinhood Chain: ETH, USDG, cbBTC, SPY, NVDA, COIN, TSLA, AAPL, META, MSTR, SPCX or QQQ. Elysium: HYPE. |
| **Fee destination** | Stakers, creator, or buy-back and burn |
| **Creator tax** | 0 to 3% on every trade, fixed at launch and shown on the token's page |
| **Snipe tax** | Always on. Buys pay 99%, 66%, then 33% in the first three seconds, then nothing. Sells are never charged it. |
| **Whitelist** | Up to 10 wallets that skip the snipe tax, listed publicly |
| **Stealth** | Hides the token from the site's lists for up to 60 minutes. It can still be traded through its direct link. |

Pairs other than the native coin are priced from a 30-minute on-chain average, so a launch starts at about the
same value whichever pair is chosen.

## Fees

| Action | Robinhood Chain | Elysium |
|---|---|---|
| Launch a token | 0.0005 ETH | 0.014 HYPE |
| Trade a V2 token | 1%, plus the creator tax if there is one | Same |
| Swap any other token on the site | 0.3% | 0.25% |
| Bridge | 0.25% | 0.25% |
| Add liquidity through the site | 0.3% | |
| Create a lock | 0.001 ETH | 0.028 HYPE |
| Collect rewards or trading fees earned by a lock | 10% of the amount collected | Same |
| Disperse | 0.0005 ETH | 0.014 HYPE |
| Sell an NFT on the marketplace | 2.5%, plus the creator's royalty | |

These are the platform's own fees. Network gas, pool fees and bridge provider fees are extra.

The 1% V2 trading fee is split in half: 0.5% to the platform and 0.5% to the destination chosen at launch. The
creator tax goes to its own destination.

Fees collect in an escrow contract. Anyone can trigger a payout, and it can only pay the recipients already
recorded on-chain. The creator's share goes to a vault that only the creator can claim from.

V1 launches use a different split, explained in the [user guide](https://ignition-x.com/docs#fees).

## Security and trust

**Enforced by the V2 contracts**

- Launch liquidity can never be removed, by anyone. The hook refuses every withdrawal.
- The V2 contracts are not upgradeable.
- The V2 launch fee, the 1% V2 trading fee and the 3% creator tax limit cannot be changed.
- Each wallet can launch at most once an hour.

**What the owner can still do**

- Add, change or disable the trading pairs available to new launches.
- Choose which routers are trusted to identify the buyer, for the snipe tax whitelist.
- Change the wallet that receives platform fees.
- Trigger a community takeover, which permanently redirects an abandoned project's future fees to its stakers.
  Fees already owed to the creator stay claimable.

**Know before you use it**

- **The V2 contracts have not had a professional audit.** Because they cannot be upgraded, a bug could not be
  patched in place.
- On Robinhood Chain the V2 contracts are owned by a 2-of-4 Safe multisig. On Elysium they are currently owned
  by a single wallet, as are the V1 launch factory and the Disperse contract on Robinhood Chain.
- Locked liquidity prevents one kind of rug pull. It says nothing about the quality of a project, and any token
  can lose all its value.

## Networks and contracts

| Network | Chain ID | Native coin | Explorer |
|---|---|---|---|
| Robinhood Chain | 4663 | ETH | [Blockscout](https://robinhoodchain.blockscout.com) |
| Elysium | 99901 | HYPE | [Explorer](https://elysium.kinetiq.xyz/explorer) |
| Robinhood Chain Testnet | 46630 | ETH | [Explorer](https://explorer.testnet.chain.robinhood.com) |

Base, Arbitrum, Optimism, Unichain, Ethereum, BNB Smart Chain, Avalanche and Polygon are listed as coming soon.

**V2 contracts**

| Contract | Role | Robinhood Chain | Elysium |
|---|---|---|---|
| `LaunchFactoryV2` | Creates launches | `0xd3D4ba9673Dea4c871361a305455EE128486Da7e` | `0xc6eB200f91A58C4b5Ef25Ee0cD9C67e7a6953761` |
| `IgnitionXHook` | Uniswap V4 hook: fees, snipe tax, locked liquidity | `0x2201b9402093d631A4bD5178204571616b0DaACC` | `0x00D049b47Ef1f688113f8771AA24C4BbBF79AacC` |
| `FeeEscrowV2` | Holds fees and pays them out | `0x86bfB5977CDB1a41f081a5Eb740A74C2F929330e` | `0xaC8e139797dDa791Ee41626Db0c710d8F8D2DF1a` |
| `TokenLockerV2` | Locks tokens and liquidity positions | `0x56956E3A7dB5d13D890be9eDC934Ef5f3FFa675d` | `0xf04413Db6acfE9d75ac42589Ff62b093b7d90675` |
| `DisperseFee` | Multi-wallet sends | `0x8D514Bd53F46c49C3EE906a3C234EFD419a3E361` | `0x7db80640948252c7cd340790e1fc1c46fc79d2c0` |

The full deployment records are in [`v2/scripts`](https://github.com/Chrissou78/Ignition-X/tree/ignitionx/v2/scripts), and the site's addresses are in
[`frontend/config/chains.ts`](https://github.com/Chrissou78/Ignition-X/blob/ignitionx/frontend/config/chains.ts).

## Architecture

```mermaid
flowchart LR
    U[User and wallet] --> F[Next.js site]
    F -->|transactions and reads| C[Contracts and Uniswap pools]
    F -->|cross-chain routes| L[LI.FI]
    C -->|events| I[Indexer]
    I --> D[(Supabase)]
    D --> F
```

Trades, launches and claims go straight from the user's wallet to the contracts. The indexer reads contract
events and stores the history behind the lists, charts and rankings.

The current code is on the [`ignitionx`](https://github.com/Chrissou78/Ignition-X/tree/ignitionx) branch; `main` is older.

| Folder | Contents |
|---|---|
| [`frontend/`](https://github.com/Chrissou78/Ignition-X/tree/ignitionx/frontend) | The site: Next.js 15, React 19, wagmi, viem and Tailwind CSS |
| [`indexer/`](https://github.com/Chrissou78/Ignition-X/tree/ignitionx/indexer) | Chain indexer, Telegram bot, Probets worker and database migrations |
| [`v2/`](https://github.com/Chrissou78/Ignition-X/tree/ignitionx/v2) | V2 contracts on Uniswap V4, in their own Hardhat project |
| [`contracts/`](https://github.com/Chrissou78/Ignition-X/tree/ignitionx/contracts) | V1 launchpad, staking, lockers, disperse, NFT and real-world asset contracts |
| [`engine/`](https://github.com/Chrissou78/Ignition-X/tree/ignitionx/engine) | Position engine for a perpetuals platform, in development |
| [`config/chains/`](https://github.com/Chrissou78/Ignition-X/tree/ignitionx/config/chains) | The chain registry shared by the site and the indexer |
| [`docs/`](https://github.com/Chrissou78/Ignition-X/tree/ignitionx/docs) | Operating guides, designs and plans |

## Run it locally

You need Node.js 22 or later, and a Supabase project for the token lists, charts and other stored data.

**1. Install the site**

```bash
git clone -b ignitionx https://github.com/Chrissou78/Ignition-X.git
cd Ignition-X/frontend
npm ci
```

**2. Create `frontend/.env.local`**

```ini
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID=
NEXT_PUBLIC_V2_ENABLED=true

# Image and metadata uploads
PINATA_JWT=
PINATA_GATEWAY=
```

Anything named `NEXT_PUBLIC_` is sent to the browser. Never put a private key, a service key or a paid RPC URL
in one.

**3. Start it**

```bash
npm run dev
```

The site opens at `http://localhost:3000`.

**The indexer** is only needed to fill your own database. Create `indexer/.env` with `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY`, then run this from the repository root:

```bash
cd indexer
npm ci
npm start
```

## Tests

Run each line from the repository root, after `npm ci` in that folder.

```bash
(cd v2 && npx hardhat test)            # V2 contracts
(cd frontend && npm run test:unit)     # Site logic
(cd indexer && npm run test:v2)        # V2 indexing
(cd indexer && npm run test:launch)    # V1 indexing, database rules, RPC handling
(cd engine && npm test)                # Position engine
```

## More documentation

- [User guide](https://ignition-x.com/docs): every feature, explained for users
- [Deploying V2](https://github.com/Chrissou78/Ignition-X/blob/ignitionx/v2/README-deploy.md): rehearse, deploy, check and hand over ownership
- [Adding a chain](https://github.com/Chrissou78/Ignition-X/blob/ignitionx/docs/multichain/adding-a-chain.md)
- [Fee modes and community takeovers](https://github.com/Chrissou78/Ignition-X/blob/ignitionx/docs/fee-modes-and-cto.md)
- [Running the Probets worker](https://github.com/Chrissou78/Ignition-X/blob/ignitionx/docs/probets-worker.md)

---

<p align="center">
  <sub>Nothing here is financial advice. Tokens launched on Ignition X are created by their users, not by the platform.</sub>
</p>
