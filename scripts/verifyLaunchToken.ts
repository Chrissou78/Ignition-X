// Generate the constructor-args module needed to verify a launched token.
//
// A LaunchToken's constructor takes (name, symbol, factory, TokenInfo), and
// the TokenInfo tuple carries the creator's logo, description and socials as
// they were AT LAUNCH. There is no way to guess those, but getTokenInfo()
// returns exactly what was passed in — LaunchFactory forces
// info.deployer = msg.sender and nothing mutates the struct afterwards, so the
// chain is the authoritative record of its own constructor arguments.
//
// Why this exists: verification stopped being automatic. Blockscout's API now
// answers 403 to programmatic requests (Cloudflare), so `hardhat verify` gets
// through to Sourcify and is refused by Blockscout — and Blockscout is the
// explorer the site links to, so a token reads "not verified" to users while
// being perfectly verified elsewhere.
//
//   npx hardhat run scripts/verifyLaunchToken.ts --network robinhood
//     TOKEN=0x… [FACTORY=0x…]
//
// then run the printed `hardhat verify` command.
import { network } from "hardhat";
import fs from "node:fs";

const TOKEN = process.env.TOKEN;
const FACTORY = process.env.FACTORY ?? "0x29cdeC8A83cD4017eC1Ec94e71CaC200eFE4d38a";

if (!TOKEN) throw new Error("set TOKEN=0x… (the launched token's address)");

const { ethers } = await network.connect();
const [signer] = await ethers.getSigners();
const token = await ethers.getContractAt("LaunchToken", TOKEN, signer);

const name = await token.name();
const symbol = await token.symbol();
const info = await token.getTokenInfo();

// The factory is a constructor argument and must be the one that ACTUALLY
// deployed this token, not whichever is current — they differ for anything
// launched before a cutover, and a wrong value makes the bytecode mismatch
// with no useful error.
const args = [
  name,
  symbol,
  FACTORY,
  {
    deployer: info.deployer,
    logo: info.logo,
    description: info.description,
    socials: {
      telegram: info.socials.telegram,
      twitter: info.socials.twitter,
      discord: info.socials.discord,
      website: info.socials.website,
      farcaster: info.socials.farcaster,
    },
  },
];

// .mjs, because package.json declares "type": "module" and hardhat-verify
// imports this file — a .js CommonJS module is rejected outright.
const out = `scripts/args-${symbol.toLowerCase()}.mjs`;
fs.writeFileSync(out, `export default ${JSON.stringify(args, null, 2)};\n`);

console.log(`${name} (${symbol})`);
console.log(`  token   : ${TOKEN}`);
console.log(`  factory : ${FACTORY}`);
console.log(`  deployer: ${info.deployer}`);
console.log(`\nwrote ${out}\n`);
console.log("Now run:\n");
console.log(
  `  npx hardhat verify --network robinhood \\\n` +
    `    --contract contracts/LaunchToken.sol:LaunchToken \\\n` +
    `    --constructor-args-path ${out} \\\n` +
    `    ${TOKEN}\n`
);
console.log("Sourcify should succeed. If Blockscout answers 403, it is refusing the");
console.log("request rather than rejecting the source — verify it by hand on the");
console.log("explorer instead: Contract -> Verify & publish -> via Sourcify, which");
console.log("imports the verification this command just published.");
