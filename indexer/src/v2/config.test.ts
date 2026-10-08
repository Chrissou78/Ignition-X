import { isV2Enabled, V2_CHAINS, v2Abis } from "./config.js";

let failures = 0;
const check = (n: string, c: boolean) => { console.log(`${c ? "ok  " : "FAIL"} ${n}`); if (!c) failures++; };

check("off when unset", isV2Enabled(4663, {}) === false);
check("off for 'TRUE' (exact match only)", isV2Enabled(4663, { V2_ENABLED: "TRUE" }) === false);
check("off for '1'", isV2Enabled(4663, { V2_ENABLED: "1" }) === false);
check("on for 'true' on a chain with a deployment", isV2Enabled(4663, { V2_ENABLED: "true" }) === true);
check("off on a chain without a deployment", isV2Enabled(46630, { V2_ENABLED: "true" }) === false);
check("4663 factory is the deployed one", V2_CHAINS[4663].factory === "0xd3D4ba9673Dea4c871361a305455EE128486Da7e");
check("4663 hook", V2_CHAINS[4663].hook === "0x2201b9402093d631A4bD5178204571616b0DaACC");
check("4663 escrow", V2_CHAINS[4663].escrow === "0x86bfB5977CDB1a41f081a5Eb740A74C2F929330e");
check("4663 pool manager", V2_CHAINS[4663].poolManager === "0x8366a39CC670B4001A1121B8F6A443A643e40951");
check("start block", V2_CHAINS[4663].startBlock === 83175453n);
check("abis cover every contract the indexer reads", (["factory", "hook", "escrow", "stakingPool", "creatorVault", "poolManagerSwapEvent", "erc20"] as const).every((k) => v2Abis[k].length > 0));

if (failures) process.exit(1);
