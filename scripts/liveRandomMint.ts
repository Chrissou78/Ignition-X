// Live proof of the Random mint mode on robinhood-testnet: create a small
// collection through the V3 factory, mint the whole supply, and confirm every
// id in range was handed out exactly once (and not in plain order).
//
// The unit tests cover this against an in-process EVM; this runs it against a
// real chain, where block.prevrandao is a real validator-supplied value rather
// than Hardhat's deterministic one.
//
// Usage: npx hardhat run scripts/liveRandomMint.ts --network robinhoodTestnet
import { network } from "hardhat";

const FACTORY = "0x4179c6EF51D38D5Da90027Fb256eC22F68841147";
const MAX_SUPPLY = 6;
const RANDOM = 1;

const { ethers } = await network.connect();

const [signer] = await ethers.getSigners();
console.log("signer:", signer.address);

const factory = await ethers.getContractAt("LaunchNFTFactory", FACTORY, signer);

const name = `RandomProof ${Math.floor(Date.now() / 1000)}`;
const tx = await factory.createCollection(
  name,
  "RNDP",
  MAX_SUPPLY,
  0, // free mint — this is about id assignment, not payment
  0,
  {
    deployer: signer.address,
    baseURI: "ipfs://placeholder/",
    coverImage: "",
    description: "random mint live proof",
    royaltyBps: 0,
  },
  RANDOM
);
const rc = await tx.wait();
const created = rc!.logs
  .map((l: any) => { try { return factory.interface.parseLog(l); } catch { return null; } })
  .find((e: any) => e?.name === "CollectionLaunched");
const address = created!.args.collection as string;
console.log("collection:", address);

const collection = await ethers.getContractAt("LaunchNFT", address, signer);
console.log("mintMode:", (await collection.mintMode()).toString(), "(1 = Random)");

const ids: number[] = [];
for (let i = 0; i < MAX_SUPPLY; i++) {
  // Worst-case gas limit, NOT an estimate — see LaunchNFT._drawRandomId's
  // gas caveat and randomMintGas() in the collection page. An estimate here
  // is what made the first live run die out of gas mid-collection.
  const mintRc = await (await collection.mint(1, { gasLimit: 180_000 })).wait();
  const ev = mintRc!.logs
    .map((l: any) => { try { return collection.interface.parseLog(l); } catch { return null; } })
    .find((e: any) => e?.name === "Minted");
  ids.push(Number(ev!.args.tokenId));
  console.log(`  mint ${i} -> id ${ids[i]}`);
}

const sorted = [...ids].sort((a, b) => a - b);
const complete = sorted.every((id, i) => id === i);
const ordered = ids.every((id, i) => id === i);
console.log("draw order:", ids.join(", "));
console.log("every id 0..%d exactly once:", MAX_SUPPLY - 1, complete);
console.log("was plain sequential:", ordered);
console.log("totalMinted:", (await collection.totalMinted()).toString());

// Sold out afterwards — the pool can't hand out a 7th id.
try {
  await collection.mint.staticCall(1);
  console.log("SoldOut guard: FAILED (a 7th mint was accepted)");
} catch {
  console.log("SoldOut guard: ok (7th mint reverts)");
}

if (!complete) throw new Error("id pool did not cover the full range exactly once");
