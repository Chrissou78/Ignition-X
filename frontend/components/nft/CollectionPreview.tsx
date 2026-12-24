"use client";

// What the collection will look like once it exists.
//
// The create form could be filled in perfectly and still give no sense of the
// result — you deployed, then found out. This mirrors the real collection
// card and a sample NFT from the actual inputs, so the cover crop, the name
// against the symbol, the price and the supply are all visible before a
// transaction is signed rather than after.
//
// It is a PREVIEW and says so: the sample traits are drawn from the same
// assignment function the real metadata uses, but with a fixed seed, so it
// shows a plausible token rather than promising a specific one.
import { useEffect, useState } from "react";
import { ImageIcon } from "lucide-react";
import { TraitDefinition, assignTraits, combinationCount } from "@/lib/traitAssignment";

export function CollectionPreview({
  name,
  symbol,
  coverFile,
  bannerFile,
  firstArtFile,
  maxSupply,
  mintPriceEth,
  mintMode,
  traits,
  nativeLabel,
}: {
  name: string;
  symbol: string;
  coverFile: File | null;
  bannerFile: File | null;
  firstArtFile: File | null;
  maxSupply: number;
  mintPriceEth: string;
  mintMode: number;
  traits: TraitDefinition[];
  nativeLabel: string;
}) {
  const cover = useObjectUrl(coverFile);
  const banner = useObjectUrl(bannerFile);
  const art = useObjectUrl(firstArtFile);

  const usable = traits.filter((t) => t.name.trim() && t.values.some((v) => v.value.trim()));
  const combos = usable.length > 0 ? combinationCount(usable) : 0;

  // One deterministic sample. assignTraits is the same function that writes
  // the real metadata, so what is shown is genuinely representative.
  let sample: { trait_type: string; value: string }[] = [];
  if (usable.length > 0 && maxSupply > 0) {
    try {
      sample = assignTraits(usable, Math.min(maxSupply, 50), 42)[0]?.attributes ?? [];
    } catch {
      sample = [];
    }
  }

  const isPremint = mintMode === 2;
  const modeLabel = mintMode === 1 ? "Random mint" : isPremint ? "Preminted" : "Ordered mint";

  return (
    <div className="space-y-3">
      <div className="text-[11px] font-bold uppercase tracking-wider text-ignite">Preview</div>

      {/* The collection card, as it appears on the browse page. */}
      <div className="rounded-panel border border-line bg-grad-panel overflow-hidden">
        <div className="h-20 bg-bg-2 relative">
          {banner ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={banner} alt="" className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full bg-gradient-to-br from-ignite/10 to-transparent" />
          )}
          <div className="absolute -bottom-6 left-4 w-14 h-14 rounded-xl overflow-hidden border-2 border-panel bg-bg-2 grid place-items-center">
            {cover ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={cover} alt="" className="w-full h-full object-cover" />
            ) : (
              <span className="font-display font-black text-lg text-ignite">
                {(symbol || "?").slice(0, 2).toUpperCase()}
              </span>
            )}
          </div>
        </div>
        <div className="pt-8 px-4 pb-4">
          <div className="font-display font-bold uppercase tracking-wide truncate">
            {name.trim() || "Untitled collection"}{" "}
            {symbol.trim() && <span className="text-ignite text-sm font-mono normal-case">${symbol.trim()}</span>}
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted mt-1.5">
            <span>{maxSupply > 0 ? maxSupply.toLocaleString("en-US") : "—"} supply</span>
            <span>
              {isPremint ? "no public mint" : `${mintPriceEth || "0"} ${nativeLabel}`}
            </span>
            <span>{modeLabel}</span>
          </div>
        </div>
      </div>

      {/* A single token, which is what a buyer actually looks at. */}
      <div className="rounded-panel border border-line bg-grad-panel p-3 flex gap-3">
        <div className="w-24 h-24 shrink-0 rounded-lg overflow-hidden bg-bg-2 border border-line grid place-items-center">
          {art ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={art} alt="" className="w-full h-full object-cover" />
          ) : (
            <ImageIcon size={20} className="text-muted" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-bold text-sm truncate">
            {(name.trim() || "Untitled")} #0
          </div>
          {sample.length > 0 ? (
            <>
              <div className="flex flex-wrap gap-1 mt-1.5">
                {sample.map((t) => (
                  <span
                    key={t.trait_type}
                    className="text-[10px] border border-line rounded px-1.5 py-0.5 text-muted"
                    title={t.trait_type}
                  >
                    <span className="text-cream">{t.trait_type}</span> {t.value}
                  </span>
                ))}
              </div>
              <p className="text-[10px] text-muted mt-1.5">
                One possible combination of {combos.toLocaleString("en-US")} — the real ones are assigned at
                generation.
              </p>
            </>
          ) : (
            <p className="text-[11px] text-muted mt-1.5">
              No traits defined. Tokens will be named &ldquo;{name.trim() || "Collection"} #id&rdquo; with no
              attributes.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/** A blob URL for a picked file, revoked when it changes or unmounts. */
function useObjectUrl(file: File | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setUrl(null);
      return;
    }
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return url;
}
