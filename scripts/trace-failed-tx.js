// scripts/trace-failed-tx.js
import hre from "hardhat";

async function main() {
  const { ethers } = await hre.network.connect();
  const txHash = "0xe49678fe99db0f3d3d9ad76be6f665b295d361fa2b5c14d9579b4eb6c7817e14";

  try {
    const trace = await ethers.provider.send("debug_traceTransaction", [
      txHash,
      { tracer: "callTracer" },
    ]);
    console.log(JSON.stringify(trace, null, 2));
  } catch (err) {
    console.error("debug_traceTransaction not supported on this RPC:", err.message);
  }
}

main();
