import { chooseRewardPanel } from "./rewardPanel.js";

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

console.log(failures === 0 ? "\nAll reward-panel checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
