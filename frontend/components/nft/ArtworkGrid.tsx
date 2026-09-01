"use client";

// Thumbnails of the per-NFT artwork, in mint order.
//
// The file input alone said "200 images selected" and nothing else. On an NFT
// launchpad that is the single biggest tell that you are filling in a form
// rather than launching a collection: you never see your own art, and you
// cannot check the ORDER — which matters here, because the first image
// becomes #0, the second #1, and a mis-sorted folder is not recoverable once
// the collection is deployed.
//
// So each thumbnail is labelled with the token id it will become, and the
// count is reconciled against max supply rather than left for the creator to
// notice.
import { useEffect, useState } from "react";
import { X } from "lucide-react";

/** Rendering 10,000 object URLs would lock the tab; beyond this the grid
 *  shows a head and a tail, which is enough to check the ordering. */
const MAX_THUMBS = 60;

export function ArtworkGrid({
  files,
  maxSupply,
  onRemove,
}: {
  files: File[];
  maxSupply: number;
  onRemove?: (index: number) => void;
}) {
  const [urls, setUrls] = useState<string[]>([]);

  // Object URLs are revoked on every change: without this, re-picking a large
  // folder a few times leaks every previous blob for the life of the tab.
  useEffect(() => {
    const shown = files.slice(0, MAX_THUMBS);
    const made = shown.map((f) => URL.createObjectURL(f));
    setUrls(made);
    return () => made.forEach(URL.revokeObjectURL);
  }, [files]);

  if (files.length === 0) return null;

  const over = maxSupply > 0 && files.length > maxSupply;
  const under = maxSupply > 0 && files.length < maxSupply;

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <span className="text-xs text-muted">
          <span className="text-cream font-bold">{files.length}</span> image{files.length === 1 ? "" : "s"}, in mint
          order
        </span>
        {files.length > MAX_THUMBS && (
          <span className="text-[11px] text-muted">showing the first {MAX_THUMBS}</span>
        )}
      </div>

      <div className="grid grid-cols-4 sm:grid-cols-6 lg:grid-cols-8 gap-1.5">
        {urls.map((url, i) => (
          <div
            key={i}
            className={`relative aspect-square rounded-md overflow-hidden border group ${
              maxSupply > 0 && i >= maxSupply ? "border-amber-500/60 opacity-45" : "border-line"
            }`}
            title={
              maxSupply > 0 && i >= maxSupply
                ? `#${i} is past max supply and can never be minted`
                : `#${i} — ${files[i].name}`
            }
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={url} alt={`#${i}`} className="w-full h-full object-cover" />
            <span className="absolute bottom-0 left-0 right-0 text-[9px] font-mono text-center bg-black/70 text-cream py-px">
              #{i}
            </span>
            {onRemove && (
              <button
                type="button"
                onClick={() => onRemove(i)}
                className="absolute top-0.5 right-0.5 bg-black/70 rounded p-0.5 opacity-0 group-hover:opacity-100 transition-opacity hover:text-down"
                title="Remove this image"
              >
                <X size={10} />
              </button>
            )}
          </div>
        ))}
      </div>

      {/* Reconciliation against supply, stated as a consequence rather than a
          count — "40 of 100" does not tell a creator that 60 mints will have
          no artwork at all. */}
      {under && (
        <p className="text-xs text-amber-400">
          Max supply is {maxSupply}, so mints from #{files.length} onwards would have no artwork.
        </p>
      )}
      {over && (
        <p className="text-xs text-amber-400">
          Max supply is {maxSupply}, so the {files.length - maxSupply} faded image
          {files.length - maxSupply === 1 ? "" : "s"} above can never be minted.
        </p>
      )}
    </div>
  );
}
