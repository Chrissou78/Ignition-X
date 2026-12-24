let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

// The flag is read at call time, so the same module instance can be exercised under each setting.
delete process.env.NEXT_PUBLIC_V2_ENABLED;
const v2 = await import("./v2.js");

check("off when unset", v2.isV2Enabled(4663) === false);
check("getV2Chain undefined when unset", v2.getV2Chain(4663) === undefined);

process.env.NEXT_PUBLIC_V2_ENABLED = "TRUE";
check("off for 'TRUE' (exact match only)", v2.isV2Enabled(4663) === false);
check("getV2Chain undefined for 'TRUE'", v2.getV2Chain(4663) === undefined);

process.env.NEXT_PUBLIC_V2_ENABLED = "true";
const c = v2.getV2Chain(4663);
check("on for 'true'", v2.isV2Enabled(4663) === true);
check("getV2Chain defined when enabled", c !== undefined);
check("factory", c?.factory === "0xd3D4ba9673Dea4c871361a305455EE128486Da7e");
check("hook", c?.hook === "0x2201b9402093d631A4bD5178204571616b0DaACC");
check("escrow", c?.escrow === "0x86bfB5977CDB1a41f081a5Eb740A74C2F929330e");
check("pool manager", c?.poolManager === "0x8366a39CC670B4001A1121B8F6A443A643e40951");
check("start block", c?.startBlock === 83175453n);
check("default universal router", c?.universalRouter === "0x8876789976dEcBfCbBbe364623C63652db8C0904");
check("quoter", c?.quoter === "0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94");
check("state view", c?.stateView === "0xF3334192D15450CdD385c8B70e03f9A6bD9E673b");
check("permit2", c?.permit2 === "0x000000000022D473030F116dDEE9F6B43aC78BA3");
check("off on a chain without a deployment", v2.isV2Enabled(46630) === false && v2.getV2Chain(46630) === undefined);
check("abis present", v2.v2Abis.factory.length > 0 && v2.v2Abis.erc20.length > 0);

if (failures) process.exit(1);
