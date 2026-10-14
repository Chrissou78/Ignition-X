// The fee numbers the home page explains. They mirror constants that are fixed in the launch contracts
// (v2/contracts/libraries/IgnitionXFeeMath.sol: BASE_FEE_BPS, PLATFORM_SHARE_BPS, MAX_CREATOR_TAX_BPS) and can
// never change, so the page states them as constants rather than reading them.
export const FEE = { BASE_BPS: 100, PLATFORM_BPS: 50, MAX_TAX_BPS: 300 } as const;

export function feeSplit(taxBps: number) {
  const tax = Math.min(FEE.MAX_TAX_BPS, Math.max(0, Math.round(taxBps)));
  return { totalBps: FEE.BASE_BPS + tax, platformBps: FEE.PLATFORM_BPS, destinationBps: FEE.BASE_BPS - FEE.PLATFORM_BPS, taxBps: tax };
}

export function bpsToPercent(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}
