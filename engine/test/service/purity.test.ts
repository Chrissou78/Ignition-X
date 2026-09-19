import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The constraint that keeps every formula in this engine testable without a
// database or a network. If a core module ever reaches for Supabase or Pyth,
// the financial logic stops being unit-testable and this test is the tripwire.
describe("core purity", () => {
  it("imports nothing from db/, price/ or service/", () => {
    const dir = join(process.cwd(), "src/core");
    const offenders: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const src = readFileSync(join(dir, file), "utf8");
      if (/from\s+"\.\.\/(db|price|service)\//.test(src)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it("imports no I/O modules at all", () => {
    const dir = join(process.cwd(), "src/core");
    const offenders: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const src = readFileSync(join(dir, file), "utf8");
      if (/from\s+"(node:|@supabase|@pythnetwork)/.test(src)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
