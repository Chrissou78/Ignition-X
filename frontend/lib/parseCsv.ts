export interface CsvParseResult {
  lines: string[];
  skippedRows: { row: number; reason: string }[];
}

/**
 * Accepts CSV/TSV text with either:
 *   address,amount
 * or a header row like "address,amount" / "wallet,qty" (auto-detected and skipped).
 * Returns plain "address,amount" lines compatible with the existing textarea parser.
 */
export function parseCsvToLines(csvText: string): CsvParseResult {
  const skippedRows: { row: number; reason: string }[] = [];
  const rawLines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const lines: string[] = [];

  rawLines.forEach((line, idx) => {
    const cols = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ""));

    if (cols.length < 2) {
      skippedRows.push({ row: idx + 1, reason: "fewer than 2 columns" });
      return;
    }

    const [first, second] = cols;

    // Skip an obvious header row (first column doesn't look like an address at all)
    if (idx === 0 && !first.startsWith("0x")) {
      skippedRows.push({ row: idx + 1, reason: "header row skipped" });
      return;
    }

    lines.push(`${first},${second}`);
  });

  return { lines, skippedRows };
}
