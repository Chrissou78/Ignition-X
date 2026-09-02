# DisperseFee — address label submission

Purpose: get `0x8D514Bd53F46c49C3EE906a3C234EFD419a3E361` recognised as a
**public multisender utility** rather than read as a project-specific bundler.

Why this is the right fix rather than obfuscation: the contract is shared
infrastructure used by every project on the platform. A fan-out from one
address to many is what a multisender *does*, and analytics tools cannot tell
a genuine airdrop from a sybil distribution without a label. Routers, CEX hot
wallets and other multisenders (Disperse.app, Multisender) are all labelled
for exactly this reason. Labelling fixes the flag at its source and helps
every launch on the platform, not one.

---

## The facts, ready to paste

| Field | Value |
|---|---|
| Contract | `0x8D514Bd53F46c49C3EE906a3C234EFD419a3E361` |
| Chain | Robinhood Chain (EVM, chain id **4663**) |
| Suggested label | `HoodXchange: Disperse (Multisender)` |
| Category | Multisender / batch transfer utility |
| Source verified | Yes — Blockscout, `contracts/DisperseFee.sol` |
| Explorer | https://robinhoodchain.blockscout.com/address/0x8D514Bd53F46c49C3EE906a3C234EFD419a3E361 |
| Project | HoodXchange — https://hoodxchange.com |
| This tool | https://disperse.hoodxchange.com |
| Owner/admin | `0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e` |
| Fee recipient | `0x72388d2b7ABaC743107a3251C6652B9d49C215C4` |
| Fee model | Flat 0.0005 ETH per transaction, accrued in-contract |

### What the contract does

Two entry points, both permissionless and usable by anyone:

- `disperseEther(address[] recipients, uint256[] amounts)` — one native
  transfer per recipient. A recipient whose transfer fails does **not** revert
  the batch; the amount is credited to `unclaimed[recipient]` and is
  withdrawable by that recipient via `withdrawUnclaimed()`.
- `disperseToken(IERC20 token, address[] recipients, uint256[] amounts)` —
  `safeTransferFrom` per recipient, straight from the caller to each
  recipient. The contract never custodies the tokens.

Bounded by `MAX_RECIPIENTS = 60`; the frontend batches at 30 per transaction.

### Why it looks like a bundle, and why it is not one

- **It is used by unrelated parties.** Any address can call it for any token.
  It is not owned by, funded by, or exclusive to any single project.
- **It never holds user funds.** Token transfers go caller → recipient
  directly via `safeTransferFrom`. Only the flat fee and failed native
  transfers ever sit in the contract.
- **It has no privileged distribution path.** No mint, no allowance on other
  people's balances, no owner-initiated transfer of user assets. The owner can
  set the fee recipient and the per-transfer gas limit, and nothing else.
- **The fan-out shape is inherent to the function.** Labelling it removes a
  false signal without hiding any true one: the sender is still visible, the
  recipients are still visible, and the amounts are still visible.

---

## Where to submit

### 1. Bubblemaps
Contact via https://bubblemaps.io — support/contact form, or `@bubblemaps` on
X. Ask for the address to be labelled as a public multisender so its
counterparties are not clustered as a single entity.

Include: the table above, the verified-source link, and the note that it is
shared infrastructure used by multiple unaffiliated projects.

### 2. Blockscout (public tag)
On the explorer page for the address: **"Add public tag"**, or
https://robinhoodchain.blockscout.com/account/tag_address. A public tag needs
review; a private tag applies only to your own account and does not help
third parties.

Suggested tag: `Disperse (Multisender)`.

### 3. Dexscreener
Dexscreener labels tokens and pairs rather than utility contracts, so there is
little to submit here directly. The useful step is the token side:
https://marketplace.dexscreener.com — Enhanced Token Info for each launched
token, which lets a project state its own distribution.

### 4. Worth adding — Arkham and Etherscan-family
- Arkham: entity/label request at https://intel.arkm.com (they accept
  labelling submissions for contracts).
- If the chain is ever indexed by an Etherscan-family explorer, submit the
  same public-name tag there.

---

## Do this too, separately from labelling

Labelling stops the tool mis-reading the contract. It does not explain any
particular distribution, and that is worth doing on its own terms:

1. **Disperse from a clearly-identified treasury address**, not a fresh
   wallet. A labelled sender turns an anonymous fan-out into an attributable
   one.
2. **Publish the recipient list** for any sizeable airdrop — a link in the
   token's socials is enough. An unexplained bundle invites the worst reading;
   a documented one cannot be misread.
3. **Announce tranches** if the distribution is staged. The shape then matches
   a stated plan rather than looking like accumulation.

These make the map readable rather than invisible, which is the outcome that
survives scrutiny.
