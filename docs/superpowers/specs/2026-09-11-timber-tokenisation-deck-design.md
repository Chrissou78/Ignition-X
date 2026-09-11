# Design — Timber Tokenisation Pitch Deck (Congo-Brazzaville → UAE)

**Date:** 2026-09-11
**Deliverable:** Interactive HTML Artifact (published, private), French primary + English version
**Audience:** The concession owner holding the 250,000 mT/yr production right
**Purpose:** Persuade him to contribute the operation into a UAE holding and tokenise it

---

## 1. The argument

One reframe carries the deck:

> **Today you own a cash flow. Tomorrow you own a valuation — and you keep the cash flow.**

He earns ~$20M/yr. That cash is real, but the asset producing it is unsellable, hard to
borrow against at sane rates, and priced by nobody. Tokenising via a UAE holding does not
take the $20M away. It puts a **multiple** on it, makes a slice of that multiple sellable,
and leaves him in control.

Pillars, in order of persuasive weight:

1. **Valuation** — $20M/yr at an entry multiple is a $74–94M asset today. A 20–25% float is
   $15–24M cash without touching next year's dividend.
2. **The processing mandate is not optional** — Forest Code Law 33-2020 Art. 97 makes local
   processing compulsory and bans log exports. He needs this capex regardless. Tokenisation
   funds it without debt, and the margin uplift re-rates the whole vehicle.
3. **EUDR deadline, 30 December 2026** — EU market access requires deforestation-free due
   diligence and geolocation traceability. Roughly 3.5 months out. Use of proceeds, and a
   genuine fit for on-chain traceability records.
4. **UAE is the correct jurisdiction, not an arbitrary one** — UAE and Congo-Brazzaville
   signed a double taxation agreement **and** an investment promotion/protection agreement on
   13 March 2023. The latter gives the holding treaty protection against expropriation. This
   converts Congolese political risk into something an international investor will price.
5. **Liquidity** — a concession interest has perhaps two plausible buyers on earth. A token
   has a market every day.

## 2. Financial model

### Assumptions (all editable in the artifact's assumptions panel)

| Input | Value | Note |
|---|---|---|
| Production right | 250,000 mT/yr | Given |
| Opco net gain, Y1 | $20.0M | Given; extracted as management fee to holding |
| Congo WHT on fees to non-residents | 20% | Confirmed. 10% for CEMAC residents. **Treaty relief may apply — verify DTT in-force status with counsel** |
| Holding-level opex | $1.2M/yr | Governance, audit, admin, reporting |
| Payout ratio | 70% of net | 30% retained |
| Entry multiple | 5.0x | EM timber, private, illiquid, single-jurisdiction |
| UAE tax | 0% free-zone qualifying income | 9% CIT alternative; participation exemption on dividends |

### Entry bridge

```
Opco gross fee Y1          $20.0M
Less Congo WHT @ 20%       ($4.0M)
Less holding opex          ($1.2M)
Net to holding Y1          $14.8M
Entry valuation @ 5.0x     $74.0M      (naive gross x5.0 would say $100.0M)
```

The naive-vs-real line is shown deliberately. His lawyer will find the WHT; far better that
we raised it first.

### WHT sensitivity — the single biggest swing in the deck

| WHT | Net to holding Y1 | Entry EV @5x | Y5 base net | Y5 EV @7x | Owner's 75% |
|---|---|---|---|---|---|
| 20% | $14.8M | $74.0M | $29.2M | $204.4M | $153.3M |
| 10% | $16.8M | $84.0M | $33.0M | $231.0M | $173.3M |
| 0% (treaty) | $18.8M | $94.0M | $36.8M | $257.6M | $193.2M |

Securing treaty relief is worth roughly **$40M of Y5 value to him personally**. This
justifies the entire legal budget on one slide.

### Cases — driven by the processing ramp (logs → sawn/veneer)

Base ramp of gross fee assuming full capex funding: Y1 $20M → Y2 $25M → Y3 $30M → Y4 $34M →
Y5 $38M. Bear achieves 15% of that uplift, bull 145%. Multiple expands with track record:
base 5.3x → 7.0x; bear 5.0x → 5.5x; bull 5.5x → 8.0x.

### Scenarios — capex funding drives the ramp achieved

| | Float | Raise | To owner | To capex | Owner keeps | Uplift achieved |
|---|---|---|---|---|---|---|
| **A** Cash-out | 20% | $14.8M | $14.8M | $0 | 80% | 60% |
| **B** All capex | 25% | $18.5M | $0 | $18.5M | 75% | 100% |
| **C** Hybrid | 25% | $18.5M | $9.3M | $9.3M | 75% | 80% |

### Outcomes to the owner (stake + 5y dividends + cash out)

| | Bear | Base | Bull |
|---|---|---|---|
| **A** | **$129.0M** | $200.1M | $249.5M |
| **B** | $111.8M | **$211.9M** | **$281.6M** |
| **C** | $118.6M | $202.1M | $260.0M |

**This is the honest fork, and it is the deck's most valuable slide:** B wins if he believes
the processing plan; A wins if he does not, because cash in hand is de-risked. The options do
not differ enough for one to be a trick, which is exactly the posture that gets a suspicious
owner to engage rather than hunt for the catch.

## 3. Cost to tokenise

Cost splits into two buckets that behave completely differently. This framing is the section's
whole point.

### Bucket 1 — Legal. Rebuilt after user challenge, 2026-09-11.

**Two errors in the first costing, both structural.**

*First, it priced a public retail prospectus.* For a $15–18.5M raise to professional
investors that is the wrong instrument. Under **FSMR s.58(1)** an ADGM offer is an **Exempt
Offer** — no prospectus, no public-offer approval — when directed only at Professional
Clients, or at no more than 50 persons in 12 months, or carrying a $100k minimum
subscription. That deletes the two largest lines outright. ADGM SPV incorporation is ~AED
15,000; market rate for tokenised-SPV legal structuring is $25–75k.

*Second, and worse, it bundled costs that have nothing to do with tokenisation* under a
heading that implied they did — inflating the apparent price of the blockchain decision.
Forming the holding, the transfer pricing study, audited accounts and vendor due diligence
are all owed when selling 20% to a trade buyer with no token involved.

So the section is now split by **who owes it**, not by what it is:

| Block | One-off | Annual |
|---|---|---|
| **A · Any sale of a stake** — SPV, transfer pricing, audit, valuation, PPM | $115–265k | $62–126k |
| **B · Legal increment for the token** — structuring + opinion, registrar, KYC/AML | $45–120k | $30–65k |
| **C · The chain** — targeted audit, validators, portal, rehearsals | $90–210k | $40–85k |
| **D · EUDR traceability** — owed either way | $150–400k | $50–120k |
| **Real cost of tokenising (B + C)** | **$135–330k** | **$70–150k** |
| Whole project | $400k–1.0M | $182–396k |

**The headline is the increment, not the total: $135–330k, or 0.2–0.4% of the $74M entry
valuation.** That is the only number that answers "what does tokenising cost."

**The legal and technical strategies turn out to be one decision.** The exempt-offer
perimeter has to hold *permanently*, not just at issuance — and `restriction.go` enforcing
KYC on every transfer at chain level is exactly what keeps it holding. A UI-level gate would
not.

### Bucket 2 — Technology. Already built; the remaining cost is hardening.

**Revised after reviewing `D:\Sermium\Yamale\Blockchain` on 2026-09-11.** Yamale is not a
build capability — it is a working Cosmos SDK v0.53 / CometBFT sovereign chain, and it
already implements this deal:

- **`x/tokenisation`** — closed-end RWA vehicle, `raise → ACTIVE → REALISED → CLOSED`.
  `holder_share_bps` is fixed at settlement and can never be edited, so dilution is
  arithmetically impossible. Income distribution to holders is **live and verified on-chain**
  (`income-that-arrives`, block 119,900).
- **`x/syndicate`** — escrowed commitments, close-or-refund, pro-rata distribution index,
  private and open secondary listings.
- **`restriction.go`** — the KYC gate runs as a bank send restriction on every transfer, not
  in the UI. This is what makes a compliant transfer-restricted security token possible, and
  the module's own comment gives the reason: a UI gate "would learn about it from a support
  ticket… while telling a regulator that its tokens are only held by onboarded investors."

Also relevant: KENDO already pairs **Yamalé** (juridique / réglementaire) with **Sermium**
(blockchain), so the "buy the regime, build the tech" split partly collapses — much of the
legal column is in-house.

**Revised again after user correction, 2026-09-11: the first costing priced a working POC as
greenfield, which was wrong.** The chain runs, the modules exist, and on-chain distribution is
verified, so this is a hardening cost, not a build cost — and a permissioned chain with a known
institutional holder base does not need a public validator economy.

| Line | One-off | Annual |
|---|---|---|
| Targeted audit — `x/tokenisation`, `x/syndicate`, send restriction (3 modules, not 18) | $40–90k | — |
| Validator set — five nodes, institutional operators | $5–15k | $10–25k |
| Subscription portal and issuance integration | $30–70k | $30–60k |
| End-to-end `x/syndicate` rehearsals | $15–35k | — |
| **Subtotal** | **$90–210k** | **$40–85k** |

The audit line is the one held against pressure to cut: "unaudited" is the single word that
stops a raise, and the owner's counsel will ask. Scoping it to the critical-path modules is the
saving; removing it is not.

**The honest constraint, and it is in the deck.** The chain is pre-testnet, unaudited, on two
validators, and `x/syndicate` has **never run on any chain** (Windows app-control blocked the
binary on 2026-09-10). The repo's own README says "do not put money on it." The user chose to
present this openly: section 18 states the platform's real condition, and section 19 funds
production readiness as a roadmap workstream. The anti-dilution argument only carries weight
from a platform honest about what it has not yet done.

**Whole project, Year 1: roughly $400k–1.0M** ($182–396k recurring) — of which only
**$135–330k is attributable to the tokenisation decision itself**.

The legal budget is now $160–385k across blocks A and B, which also re-rates the treaty
argument on slide 9: relief is worth ~$40M against a legal budget of that size, so the return
is **over a hundred times**, not fifty.

*Pricing is benchmark-derived pending a real audit quote and UAE counsel's fee; every line is
editable in the deck's assumptions panel.*

## 4. Structure and risk

- Flow diagram: Congo opco → management fee (−WHT) → UAE holding → token holders.
- Why UAE specifically: the 2023 DTT + investment protection treaty with Congo, participation
  exemption, banking access, ADGM/DIFC securities regime.
- **This is a security token, and that is the feature.** Dividend-paying and tradeable means
  regulated. Framed as "we do this inside a regime", never as avoidance.
- What he gives up, stated plainly: audited accounts, disclosure, EUDR/FSC traceability spend,
  minority-holder obligations, transfer pricing scrutiny.
- Risks with mitigations: WHT/transfer-pricing exposure, BEAC repatriation friction, timber
  price cycle, political risk (mitigated by the BIT), token liquidity risk, EUDR non-compliance.
- **Governance early, not late.** He retains 75–80% and the board. It is his first unspoken
  fear; naming it in the first third defuses it.

## 5. Deck structure (~22 slides)

1. Title
2. The asset — 250,000 mT/yr, what the right actually is
3. Today: $20M/yr, and an asset nobody can price
4. The hidden problem: you own a cash flow, not a valuation
5. **You keep control** — 75–80% and the board (placed early, deliberately)
6. The move: contribute into a UAE holding
7. Why UAE specifically — DTT + investment protection treaty, March 2023
8. What tokenisation actually means (*titres numériques*, minimal crypto vocabulary)
9. Structure flow diagram
10. From profit to valuation — the multiple is the entire point
11. The entry bridge, WHT shown honestly
12. WHT sensitivity — why the legal budget pays for itself
13. The processing mandate: Law 33-2020 Art. 97 — not optional
14. EUDR, 30 Dec 2026 — the clock
15. The 5-year ramp: logs → sawn/veneer
16. Projection table + chart (bear/base/bull)
17. Dividend flow to holders
18. **Scenario A / B / C side by side — interactive**
19. Outcomes matrix: 9 combinations, his total in each
20. Cost to tokenise: buy the regime, build the tech
21. Risks and mitigations
22. Roadmap 0–3–6–12 months, and the decision asked for

## 6. Build notes

- Interactive HTML Artifact; live scenario toggle (A/B/C × bear/base/bull) driven in the room.
- Editable assumptions panel so real figures overwrite benchmarks before the meeting.
- Charts per the dataviz skill; theme applied for an institutional look.
- **French primary.** Crypto vocabulary kept out — this audience hears "crypto" as
  "unserious". *Titres numériques*, *société holding*, *dividendes*.
- English second version for UAE structuring partners.

## 7. Open items

- Yamale ballpark pricing — user to supply; benchmarks stand in meanwhile.
- **UAE–Congo DTT in-force status** — signed 13 March 2023, ratification unconfirmed. Counsel
  to verify. Modelled at 20% WHT (conservative) with 10%/0% sensitivity shown.

- **Jurisdiction has a fallback, and the deck now says so.** Congo's ratified treaty network is
  small: CEMAC, France, Italy, Mauritius in force; China signed 2018 with ratification
  authorised 2020; UAE signed 2023, in force unconfirmed. Treaty dividend rates are France and
  Italy 15%, Mauritius 5%, China 5%/10%; CEMAC residents pay 10% rather than 20% services WHT.

  **If the UAE treaty is not in force, Mauritius is the fallback** — ratified, best rate in the
  network, established African holding jurisdiction. What it loses is the March 2023 investment
  protection agreement (the anti-expropriation argument) and ADGM's digital securities regime.
  This is a phase 1 decision and slide 7 frames it as one, because the owner's counsel will
  ask it.

  *Mechanism correction:* the treaty rates above are dividend rates. The 20% modelled here is
  on the **management fee**, where relief runs through the business-profits article — no
  permanent establishment, no source taxation — so it is eliminated rather than reduced.
- Species mix and current processing capacity — would sharpen the ramp if available.
