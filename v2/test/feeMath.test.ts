import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.create();

// Deterministic PRNG (mulberry32) so a failing randomised case can be replayed.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A random bigint of up to `bits` bits, built from 32-bit chunks.
function randBig(next: () => number, bits: number): bigint {
  let v = 0n;
  for (let i = 0; i < bits; i += 32) v = (v << 32n) | BigInt(Math.floor(next() * 4294967296));
  return v & ((1n << BigInt(bits)) - 1n);
}

describe("IgnitionXFeeMath", () => {
  let h: any;
  before(async () => {
    h = await ethers.deployContract("FeeMathHarness");
  });

  describe("totalBps", () => {
    it("is the 1% base plus the creator tax", async () => {
      expect(await h.totalBps(0)).to.equal(100n);
      expect(await h.totalBps(300)).to.equal(400n);
    });
  });

  describe("feeOnGross (floor)", () => {
    it("takes 1% of a round amount exactly", async () => {
      expect(await h.feeOnGross(10n ** 18n, 100)).to.equal(10n ** 16n);
    });
    it("floors dust to zero and handles zero", async () => {
      expect(await h.feeOnGross(99, 100)).to.equal(0n);
      expect(await h.feeOnGross(0, 100)).to.equal(0n);
    });
    it("does not overflow at 1e27-scale amounts", async () => {
      expect(await h.feeOnGross(10n ** 36n, 400)).to.equal(4n * 10n ** 34n);
    });
  });

  describe("feeOnNet (ceil)", () => {
    it("matches the brief's exact-out buy row", async () => {
      expect(await h.feeOnNet(3969407258688369n, 100)).to.equal(40095022815035n);
    });
    it("matches the brief's exact-out sell row", async () => {
      expect(await h.feeOnNet(10n ** 17n, 100)).to.equal(1010101010101011n);
    });
    it("is zero for zero", async () => {
      expect(await h.feeOnNet(0, 100)).to.equal(0n);
    });
    it("rounds up to the next wei, never down", async () => {
      // ceil(1 * 100 / 9900) = 1
      expect(await h.feeOnNet(1, 100)).to.equal(1n);
    });
    it("does not overflow at 1e27-scale amounts", async () => {
      expect(await h.feeOnNet(10n ** 36n, 400)).to.equal(
        (10n ** 36n * 400n + 9599n) / 9600n,
      );
    });
    it("reverts at 100% or more, where a fee on the net has no meaning (the hook never passes more than 400)", async () => {
      // Exactly 1e4 divides by zero; above it the subtraction underflows. Both are panics, never a value.
      await expect(h.feeOnNet(1n, 10_000)).to.be.revertedWithPanic(0x12);
      await expect(h.feeOnNet(0n, 10_000)).to.be.revertedWithPanic(0x12);
      await expect(h.feeOnNet(1n, 10_001)).to.be.revertedWithPanic(0x11);
      // Just below, it is defined (and enormous, as it should be).
      expect(await h.feeOnNet(1n, 9_999)).to.equal(9_999n);
    });
    it("makes the fee exactly bps of the gross, rounded up by at most one wei (seeded, 600 cases)", async () => {
      const next = rng(0xf00d);
      const bpsChoices = [100n, 101n, 250n, 399n, 400n];
      for (let i = 0; i < 600; i++) {
        const net = randBig(next, 1 + Math.floor(next() * 120));
        const bps = bpsChoices[Math.floor(next() * bpsChoices.length)];
        const fee: bigint = await h.feeOnNet(net, bps);
        const gross = net + fee;
        // The fee is at least bps of the gross...
        expect(fee * 10_000n >= gross * bps, `lower bound net=${net} bps=${bps}`).to.equal(true);
        // ...and one wei less would be too little.
        if (fee > 0n) {
          expect((fee - 1n) * 10_000n < (gross - 1n) * bps, `tight net=${net} bps=${bps}`).to.equal(true);
        }
      }
    });
  });

  describe("split", () => {
    it("with no creator tax, splits 50/50 and the tax bucket is empty", async () => {
      const [p, b, t] = await h.split(10n ** 16n, 0);
      expect([p, b, t]).to.deep.equal([5n * 10n ** 15n, 5n * 10n ** 15n, 0n]);
    });
    it("with a 3% creator tax, the creator gets 3/4 of the fee", async () => {
      const [p, b, t] = await h.split(4n * 10n ** 16n, 300);
      expect([p, b, t]).to.deep.equal([5n * 10n ** 15n, 5n * 10n ** 15n, 3n * 10n ** 16n]);
    });
    it("gives the rounding remainder to the tax bucket", async () => {
      const [p, b, t] = await h.split(7, 300);
      // floor(7*50/400) = 0 each, so everything lands in the tax bucket.
      expect([p, b, t]).to.deep.equal([0n, 0n, 7n]);
      expect(p + b + t).to.equal(7n);
    });
    it("stays total and exact at the largest tax a uint16 can carry (65535 bps, far past the 300 cap)", async () => {
      // The hook and the factory cap the tax at 300, but split itself must never revert or lose a wei
      // whatever it is given, since a revert in a swap would freeze a pool.
      expect(await h.totalBps(65_535)).to.equal(65_635n);
      for (const fee of [0n, 1n, 2n, 65_634n, 65_635n, 10n ** 18n + 7n, 2n ** 200n]) {
        const [p, b, t] = await h.split(fee, 65_535);
        expect(p + b + t, `sum fee=${fee}`).to.equal(fee);
        expect(p).to.equal(b);
        expect(p).to.equal((fee * 50n) / 65_635n);
      }
    });

    it("always sums to the fee and keeps platform == baseDest", async () => {
      const fees = [0n, 1n, 2n, 3n, 99n, 100n, 101n, 12345n, 10n ** 18n + 7n];
      const taxes = [0, 1, 150, 299, 300];
      for (const fee of fees) {
        for (const tax of taxes) {
          const [p, b, t] = await h.split(fee, tax);
          expect(p + b + t, `sum fee=${fee} tax=${tax}`).to.equal(fee);
          expect(p, `platform==baseDest fee=${fee} tax=${tax}`).to.equal(b);
          const total = 100n + BigInt(tax);
          if ((fee * 50n) % total === 0n) {
            expect(p).to.equal((fee * 50n) / total);
          }
        }
      }
    });
  });

  describe("snipeBps", () => {
    const T = 1_800_000_000n;
    it("steps 9900, 6600, 3300 by whole second, then zero", async () => {
      expect(await h.snipeBps(T, T)).to.equal(9900n);
      expect(await h.snipeBps(T, T + 1n)).to.equal(6600n);
      expect(await h.snipeBps(T, T + 2n)).to.equal(3300n);
      expect(await h.snipeBps(T, T + 3n)).to.equal(0n);
      expect(await h.snipeBps(T, T + 1000n)).to.equal(0n);
    });
    it("treats a clock before launch as the first second instead of reverting", async () => {
      expect(await h.snipeBps(T, T - 1n)).to.equal(9900n);
      expect(await h.snipeBps(T, 0)).to.equal(9900n);
    });
  });
});
