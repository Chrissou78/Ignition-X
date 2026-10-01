"use client";

import { Flame, Sprout, GraduationCap, Trophy, type LucideIcon } from "lucide-react";

export type FilterKey = "trending" | "new" | "graduating" | "graduated" | "all";
export type SortKey = "mc" | "age" | "bonding" | "change";

const TABS: { key: FilterKey; label: string; icon?: LucideIcon }[] = [
  { key: "trending", label: "Trending", icon: Flame },
  { key: "new", label: "New", icon: Sprout },
  { key: "graduating", label: "Graduating", icon: GraduationCap },
  { key: "graduated", label: "Graduated", icon: Trophy },
  { key: "all", label: "All" },
];

export function FilterTabs({
  filter, onFilter, sort, onSort, search, onSearch,
}: {
  filter: FilterKey;
  onFilter: (f: FilterKey) => void;
  sort: SortKey;
  onSort: (s: SortKey) => void;
  search: string;
  onSearch: (s: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 mb-5">
      <div className="flex gap-2 flex-wrap">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => onFilter(t.key)}
            className={`px-3.5 py-1.5 rounded-full text-sm font-bold border transition-colors ${
              filter === t.key ? "bg-grad-chrome text-[#06110B] border-transparent shadow-goldGlow" : "border-line text-muted hover:text-cream hover:border-silver/50"
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              {t.icon && <t.icon size={14} strokeWidth={2.5} />}
              {t.label}
            </span>
          </button>
        ))}
      </div>

      <div className="flex-1 min-w-[180px]">
        <input
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="Search name, ticker, or address…"
          className="w-full bg-bg/70 border border-line rounded-full px-4 py-1.5 text-sm outline-none focus:border-silver"
        />
      </div>

      <div className="flex items-center gap-2 text-sm text-muted">
        <span>Sort</span>
        <select
          value={sort}
          onChange={(e) => onSort(e.target.value as SortKey)}
          className="bg-bg/70 border border-line rounded-lg px-2 py-1.5 text-cream outline-none focus:border-silver"
        >
          <option value="mc">Market cap</option>
          <option value="age">Newest</option>
          <option value="bonding">Bonding %</option>
          <option value="change">24h change</option>
        </select>
      </div>
    </div>
  );
}
