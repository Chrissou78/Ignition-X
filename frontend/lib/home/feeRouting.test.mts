// Run: npx tsx lib/home/feeRouting.test.mts
import { FEE, feeSplit, bpsToPercent } from "./feeRouting.js";
let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
check("constants mirror the contract", FEE.BASE_BPS === 100 && FEE.PLATFORM_BPS === 50 && FEE.MAX_TAX_BPS === 300);
const s0 = feeSplit(0);
check("no tax: 1% total, 0.5 + 0.5", s0.totalBps === 100 && s0.platformBps === 50 && s0.destinationBps === 50 && s0.taxBps === 0);
const s3 = feeSplit(300);
check("3% tax on top", s3.totalBps === 400 && s3.taxBps === 300);
check("tax clamped to 3%", feeSplit(999).taxBps === 300 && feeSplit(-5).taxBps === 0);
check("percent text", bpsToPercent(50) === "0.5%" && bpsToPercent(100) === "1%" && bpsToPercent(300) === "3%" && bpsToPercent(250) === "2.5%");
if (failures > 0) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("feeRouting: all ok");
