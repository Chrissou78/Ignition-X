// frontend/lib/isoCountries.ts
// ISO 3166-1 numeric country codes — the format KYCVerifier.sol's
// `countryCode` (uint16) expects, matching Qwilon's own convention (its
// RWASecurityToken hardcodes the same four restricted codes below at init).
// Not exhaustive — common countries plus the restricted list; extend as
// needed rather than trying to enumerate all ~250 up front.
export const COUNTRIES: { code: number; name: string }[] = [
  { code: 840, name: "United States" },
  { code: 826, name: "United Kingdom" },
  { code: 250, name: "France" },
  { code: 276, name: "Germany" },
  { code: 724, name: "Spain" },
  { code: 380, name: "Italy" },
  { code: 620, name: "Portugal" },
  { code: 124, name: "Canada" },
  { code: 36, name: "Australia" },
  { code: 392, name: "Japan" },
  { code: 156, name: "China" },
  { code: 356, name: "India" },
  { code: 484, name: "Mexico" },
  { code: 76, name: "Brazil" },
  { code: 710, name: "South Africa" },
  { code: 410, name: "South Korea" },
  { code: 528, name: "Netherlands" },
  { code: 56, name: "Belgium" },
  { code: 756, name: "Switzerland" },
  { code: 40, name: "Austria" },
  { code: 752, name: "Sweden" },
  { code: 578, name: "Norway" },
  { code: 208, name: "Denmark" },
  { code: 246, name: "Finland" },
  { code: 372, name: "Ireland" },
  { code: 554, name: "New Zealand" },
  { code: 702, name: "Singapore" },
  { code: 616, name: "Poland" },
];

// Same four codes RWASecurityToken.sol's simplified compliance check (Phase
// 3.6) restricts by default.
export const RESTRICTED_COUNTRY_CODES = new Set([408, 364, 760, 192]); // North Korea, Iran, Syria, Cuba

export function countryName(code: number): string {
  return COUNTRIES.find((c) => c.code === code)?.name ?? `Country ${code}`;
}
