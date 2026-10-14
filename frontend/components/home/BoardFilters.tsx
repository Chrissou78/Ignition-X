"use client";
// Tabs, filters, sort, search and the cards/table toggle for the board. On narrow screens the filters fold behind
// a Filters button.
import { useEffect, useRef, useState } from "react";
import { Flame, Sprout, GraduationCap, Trophy, SlidersHorizontal, LayoutGrid, Rows3, type LucideIcon } from "lucide-react";
import { clearFilters, hasActiveFilters, type BoardParams, type BoardTab } from "@/lib/home/boardParams";

const TABS: { key: BoardTab; label: string; icon?: LucideIcon }[] = [
  { key: "trending", label: "Trending", icon: Flame },
  { key: "new", label: "New", icon: Sprout },
  { key: "graduating", label: "Near graduation", icon: GraduationCap },
  { key: "graduated", label: "Graduated", icon: Trophy },
  { key: "all", label: "All" },
];

const SELECT = "bg-bg/70 border border-line rounded-lg px-2 py-1.5 text-sm text-cream outline-none focus:border-silver [&>option]:bg-panel";

function Select<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { v: T; t: string }[]; onChange: (v: T) => void }) {
  return (
    <label className="flex flex-col gap-1 text-[10px] uppercase tracking-wide font-bold text-muted">
      {label}
      <select className={SELECT} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}
      </select>
    </label>
  );
}

export function BoardFilters({ params, onChange, pairs, count }: { params: BoardParams; onChange: (p: BoardParams) => void; pairs: string[]; count: number }) {
  const [open, setOpen] = useState(false);
  // The search box keeps its own text so typing is never rewritten, and reaches the URL (one server request) only
  // after a pause. `sentQ` is the last value this component pushed, to tell an outside change from our own.
  const [q, setQ] = useState(params.q);
  const sentQ = useRef(params.q);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ params, onChange });
  latest.current = { params, onChange };
  const cancelPending = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  useEffect(() => {
    if (params.q !== sentQ.current) { cancelPending(); sentQ.current = params.q; setQ(params.q); }
  }, [params.q]);
  useEffect(() => cancelPending, []);
  const onSearch = (v: string) => {
    setQ(v);
    cancelPending();
    timer.current = setTimeout(() => {
      timer.current = null;
      sentQ.current = v;
      latest.current.onChange({ ...latest.current.params, q: v });
    }, 300);
  };
  const set = <K extends keyof BoardParams>(k: K, v: BoardParams[K]) => onChange({ ...params, [k]: v });
  const sortable = params.tab !== "trending" && params.tab !== "all";
  return (
    <div className="mb-5 flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {TABS.map((t) => (
          <button key={t.key} aria-pressed={params.tab === t.key} onClick={() => set("tab", t.key)}
            className={`px-3.5 py-1.5 rounded-full text-sm font-bold border transition-colors ${params.tab === t.key ? "bg-grad-chrome text-[#06110B] border-transparent shadow-goldGlow" : "border-line text-muted hover:text-cream hover:border-silver/50"}`}>
            <span className="inline-flex items-center gap-1.5">{t.icon && <t.icon size={14} strokeWidth={2.5} />}{t.label}</span>
          </button>
        ))}
        <span className="ml-auto text-xs text-muted">{count} coin{count === 1 ? "" : "s"}</span>
        <div className="flex border border-line rounded-full overflow-hidden">
          <button aria-label="Cards" aria-pressed={params.view === "cards"} onClick={() => set("view", "cards")} className={`px-2.5 py-1.5 ${params.view === "cards" ? "bg-white/10 text-cream" : "text-muted"}`}><LayoutGrid size={15} /></button>
          <button aria-label="Table" aria-pressed={params.view === "table"} onClick={() => set("view", "table")} className={`px-2.5 py-1.5 ${params.view === "table" ? "bg-white/10 text-cream" : "text-muted"}`}><Rows3 size={15} /></button>
        </div>
        <button aria-expanded={open} onClick={() => setOpen((o) => !o)} className="md:hidden inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-line text-sm text-muted">
          <SlidersHorizontal size={14} /> Filters{hasActiveFilters(params) ? " •" : ""}
        </button>
      </div>
      <div className={`${open ? "grid" : "hidden"} md:grid grid-cols-2 md:grid-cols-[repeat(6,minmax(0,1fr))_2fr] gap-2 items-end`}>
        <Select label="Pair" value={params.pair} onChange={(v) => set("pair", v)} options={[{ v: "any", t: "Any pair" }, ...pairs.map((p) => ({ v: p, t: p }))]} />
        <Select label="Fees go to" value={params.fee} onChange={(v) => set("fee", v)} options={[{ v: "any", t: "Any" }, { v: "stakers", t: "Stakers" }, { v: "creator", t: "Creator" }, { v: "burn", t: "Burn" }]} />
        <Select label="Creator tax" value={params.tax} onChange={(v) => set("tax", v)} options={[{ v: "any", t: "Any" }, { v: "none", t: "None" }, { v: "taxed", t: "With tax" }]} />
        <Select label="Market cap" value={params.mc} onChange={(v) => set("mc", v)} options={[{ v: "any", t: "Any" }, { v: "lt10k", t: "Under $10k" }, { v: "10k-100k", t: "$10k–100k" }, { v: "gt100k", t: "Over $100k" }]} />
        <Select label="Launched" value={params.age} onChange={(v) => set("age", v)} options={[{ v: "any", t: "Any time" }, { v: "24h", t: "Last 24 h" }, { v: "7d", t: "Last 7 days" }, { v: "30d", t: "Last 30 days" }]} />
        <Select label="Sort" value={params.sort} onChange={(v) => set("sort", v)} options={[{ v: "mc", t: "Market cap" }, { v: "age", t: "Newest" }, { v: "bonding", t: "Bonding" }, { v: "change", t: "24h change" }, { v: "burned", t: "Most burned" }]} />
        <input value={q} onChange={(e) => onSearch(e.target.value)} aria-label="Search coins" placeholder="Search name, ticker or address"
          className="col-span-2 md:col-span-1 bg-bg/70 border border-line rounded-lg px-3 py-1.5 text-sm text-cream outline-none focus:border-silver" />
      </div>
      {!sortable && <p className="text-[11px] text-muted -mt-1">{params.tab === "trending" ? "Trending is ranked by trades in the last 24 h." : "All is ranked by latest activity."}</p>}
      {hasActiveFilters(params) && (
        <button onClick={() => { cancelPending(); sentQ.current = ""; setQ(""); onChange(clearFilters(params)); }} className="self-start text-xs text-gold-lite hover:text-gold">Clear filters</button>
      )}
    </div>
  );
}
