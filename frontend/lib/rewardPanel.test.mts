import { chooseRewardPanel, chooseV2RewardPanels, isV2Row, type V2RoutingRow } from "./rewardPanel.js";
import { DEST } from "./v2/createParams.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
const VAULT = "0x2222222222222222222222222222222222222222";
const CTO = "2026-10-01T00:00:00Z";
const settled = { loading: false, vaultLoading: false };

console.log("chooseRewardPanel");
check("pending while the vault read is loading", chooseRewardPanel({ vault: undefined, mode: "unknown", loading: true, vaultLoading: true }) === "pending");
check("pending while the vault read is loading, even if a mode is known", chooseRewardPanel({ vault: VAULT, mode: "creator", loading: false, vaultLoading: true }) === "pending");
check("no vault -> staking", chooseRewardPanel({ vault: undefined, mode: "unknown", ...settled }) === "staking");
check("no vault -> staking even while the position read is still loading", chooseRewardPanel({ vault: undefined, mode: "unknown", loading: true, vaultLoading: false }) === "staking");
check("vault + live target staking -> staking", chooseRewardPanel({ vault: VAULT, mode: "staking", ...settled }) === "staking");
check("vault + live target vault -> creator", chooseRewardPanel({ vault: VAULT, mode: "creator", ...settled }) === "creator");
check("vault + live target vault -> creator, even with a ctoAt (the chain is the truth)", chooseRewardPanel({ vault: VAULT, mode: "creator", ctoAt: CTO, ...settled }) === "creator");
check("vault + unknown settled + ctoAt -> staking", chooseRewardPanel({ vault: VAULT, mode: "unknown", ctoAt: CTO, ...settled }) === "staking");
check("vault + unknown settled, no ctoAt -> creator", chooseRewardPanel({ vault: VAULT, mode: "unknown", ...settled }) === "creator");
check("vault + unknown settled, ctoAt null -> creator", chooseRewardPanel({ vault: VAULT, mode: "unknown", ctoAt: null, ...settled }) === "creator");
check("vault + position still loading -> pending", chooseRewardPanel({ vault: VAULT, mode: "unknown", loading: true, vaultLoading: false }) === "pending");
check("caller pending -> pending", chooseRewardPanel({ vault: VAULT, mode: "creator", pending: true, ...settled }) === "pending");
check("caller pending -> pending, even with no vault", chooseRewardPanel({ vault: undefined, mode: "unknown", pending: true, ...settled }) === "pending");

// --- Ignition X V2 routing ---------------------------------------------------------------------------------------------
console.log("\nchooseV2RewardPanels");
const CREATOR = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OTHER = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const POOL = "0xB559eb242BCf7287D65cC2383b5fa9Af6DaF210a";
const CVAULT = "0x9626530BdeaF8bC10F947C48Ac755Dac550fCC0e";
const v2: V2RoutingRow = { version: 2, creator: CREATOR, base_dest: DEST.Stakers, tax_dest: DEST.Creator, staking_pool_address: POOL, creator_vault_address: CVAULT };
const routes = (r: Partial<V2RoutingRow>, wallet?: string | null, vaultCreator?: string | null, creatorFunds?: boolean) =>
  chooseV2RewardPanels({ row: { ...v2, ...r }, wallet, vaultCreator, creatorFunds }).join(",");

check("base share to Stakers -> v2-staking for any wallet, creator panel only for the creator", routes({}, OTHER) === "v2-staking" && routes({}, CREATOR) === "v2-staking,v2-creator");
check("staking panel is shown with no wallet connected", routes({}, null) === "v2-staking");
check("tax to Stakers (base to Creator) -> v2-staking too", routes({ base_dest: DEST.Creator, tax_dest: DEST.Stakers }, OTHER) === "v2-staking");
check("Stakers and Burn with nothing in the vault -> v2-staking, no creator panel even for the creator", routes({ base_dest: DEST.Stakers, tax_dest: DEST.Burn }, CREATOR) === "v2-staking" && routes({ base_dest: DEST.Stakers, tax_dest: DEST.Burn }, CREATOR, null, false) === "v2-staking");
check("Stakers and Burn but the vault still holds fees -> the holder keeps v2-creator, others do not get it", routes({ base_dest: DEST.Stakers, tax_dest: DEST.Burn }, CREATOR, null, true) === "v2-staking,v2-creator" && routes({ base_dest: DEST.Stakers, tax_dest: DEST.Burn }, OTHER, null, true) === "v2-staking");
// After a community takeover the indexer rewrites both destinations to Stakers; fees booked to the Creator before it
// are still in the vault or the escrow and still the holder's to claim.
const ctoRow = { base_dest: DEST.Stakers, tax_dest: DEST.Stakers };
check("CTO'd (Stakers/Stakers) with a vault or escrow balance -> v2-creator for the holder", routes(ctoRow, CREATOR, null, true) === "v2-staking,v2-creator");
check("CTO'd with a balance -> v2-creator follows the on-chain holder after a hand-over", routes(ctoRow, OTHER, OTHER, true) === "v2-staking,v2-creator" && routes(ctoRow, CREATOR, OTHER, true) === "v2-staking");
check("CTO'd with nothing left to claim -> no creator panel", routes(ctoRow, CREATOR, null, false) === "v2-staking" && routes(ctoRow, CREATOR) === "v2-staking");
check("funds but no vault address -> no creator panel", routes({ ...ctoRow, creator_vault_address: null }, CREATOR, null, true) === "v2-staking");
check("funds but no wallet connected -> no creator panel", routes(ctoRow, null, null, true) === "v2-staking");
check("a V1 row never gets a creator panel from funds either", routes({ ...ctoRow, version: 1 }, CREATOR, null, true) === "");
check("Creator for both shares -> only the creator's wallet gets v2-creator, nobody gets v2-staking", routes({ base_dest: DEST.Creator, tax_dest: DEST.Creator }, CREATOR) === "v2-creator" && routes({ base_dest: DEST.Creator, tax_dest: DEST.Creator }, OTHER) === "");
check("Burn for both shares -> no V2 reward panel at all", routes({ base_dest: DEST.Burn, tax_dest: DEST.Burn }, CREATOR) === "");
check("creator match ignores address case", routes({ base_dest: DEST.Creator }, CREATOR.toLowerCase()) === "v2-creator");
check("after a vault hand-over the new holder gets the creator panel and the original creator does not", routes({}, OTHER, OTHER) === "v2-staking,v2-creator" && routes({}, CREATOR, OTHER) === "v2-staking");
check("no staking pool address -> no staking panel", routes({ staking_pool_address: null }, OTHER) === "" && routes({ staking_pool_address: "0x0000000000000000000000000000000000000000" }, OTHER) === "");
check("no vault address -> no creator panel", routes({ creator_vault_address: null }, CREATOR) === "v2-staking");
check("missing dests fall back to the factory defaults (base Stakers, tax Creator)", routes({ base_dest: null, tax_dest: null }, CREATOR) === "v2-staking,v2-creator");
check("a V1 row never routes to a V2 panel, whatever else it carries", routes({ version: 1 }, CREATOR) === "" && routes({ version: undefined }, CREATOR) === "" && routes({ version: null }, CREATOR) === "");
check("isV2Row", isV2Row({ version: 2 }) && !isV2Row({ version: 1 }) && !isV2Row({}) && !isV2Row(null));

console.log(failures === 0 ? "\nAll reward-panel checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
