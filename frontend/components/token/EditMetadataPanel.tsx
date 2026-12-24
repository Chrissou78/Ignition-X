"use client";

// Lets a token's on-chain deployer re-submit its off-chain metadata
// (launch_metadata: description/logo_url/banner_url/socials) after launch —
// closes a real gap: /api/save-metadata already existed, signature-verified
// against the on-chain deployer, but nothing in the UI ever called it. If
// the initial post-launch save (the create flow's sync from the chain, and its signed banner save)
// ever fails silently — closed tab, network blip, whatever — there was previously no way to fix it short of
// a direct DB edit. Confirmed live: a real launch ended up with NO
// launch_metadata row at all, which is exactly why its logo/banner were
// missing on the main page (TokenCard has no on-chain fallback, unlike this
// page's own TokenHeader, which reads logo/description/socials from
// getTokenInfo() directly and never actually needed this for itself) —
// banner especially has no on-chain form at all, so a failed save loses it
// for good until re-submitted here.
import { useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { Pencil } from "lucide-react";
import { ChainUiConfig } from "@/config/chains";
import { uploadTokenMedia } from "@/lib/api";
import { ImagePicker } from "@/components/ImagePicker";
import { ExtraSocialsEditor, cleanExtraSocials } from "@/components/ExtraSocialsEditor";
import { parseExtraSocials, ExtraSocial } from "@/lib/socialPlatforms";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { normalizeUrl } from "@/lib/url-safety";
import { buildMetadataSignPayload } from "@/lib/launchMetadata";

interface ExistingMetadata {
  description: string | null;
  logo_url: string | null;
  banner_url: string | null;
  website_url: string | null;
  twitter_url: string | null;
  telegram_url: string | null;
  discord_url: string | null;
  extra_socials?: unknown;
}

export function EditMetadataPanel({
  chain,
  tokenAddress,
  deployer,
  existing,
  onSaved,
}: {
  chain: ChainUiConfig;
  tokenAddress: `0x${string}`;
  // Only rendered by the parent when this matches the connected wallet —
  // still re-checked here since this component could in principle be
  // reused/rendered in a context that didn't do that gate.
  deployer: `0x${string}` | undefined;
  existing: ExistingMetadata | null;
  onSaved?: () => void;
}) {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [open, setOpen] = useState(false);

  const [description, setDescription] = useState(existing?.description ?? "");
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [bannerFile, setBannerFile] = useState<File | null>(null);
  const [website, setWebsite] = useState(existing?.website_url ?? "");
  const [twitter, setTwitter] = useState(existing?.twitter_url ?? "");
  const [telegram, setTelegram] = useState(existing?.telegram_url ?? "");
  const [discord, setDiscord] = useState(existing?.discord_url ?? "");
  // Seeded through parseExtraSocials rather than trusted raw: the column is
  // JSONB, so a hand-edited or older row can hold anything.
  const [extraSocials, setExtraSocials] = useState<ExtraSocial[]>(() =>
    parseExtraSocials(existing?.extra_socials)
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // Two ways in: the on-chain deployer (self-service, no extra signature
  // needed just to SEE the button), or an ADMIN_WALLETS wallet — added so a
  // launch's metadata can still be fixed if the deployer is unreachable.
  // Whether a connected wallet is actually an admin can't be checked
  // client-side (ADMIN_WALLETS is server-only), so a non-deployer instead
  // gets a small "sign in as admin" affordance; the real check happens
  // server-side in /api/save-metadata either way.
  const isDeployer = !!address && !!deployer && address.toLowerCase() === deployer.toLowerCase();
  const [adminAuth, setAdminAuth] = useState<{ wallet: string; signature: string; timestamp: number } | null>(null);
  const [adminUnlocking, setAdminUnlocking] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const canEdit = isDeployer || !!adminAuth;

  async function handleAdminUnlock() {
    if (!address) return;
    setAdminUnlocking(true);
    setAdminError(null);
    try {
      const timestamp = Date.now();
      const message = `Ignition X admin access\ntimestamp:${timestamp}`;
      const signature = await signMessageAsync({ message });
      setAdminAuth({ wallet: address, signature, timestamp });
    } catch (err: any) {
      setAdminError(err?.shortMessage ?? err?.message ?? "Failed to unlock");
    } finally {
      setAdminUnlocking(false);
    }
  }

  if (!address) return null;

  async function handleSave() {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      let logoUrl = existing?.logo_url ?? undefined;
      if (logoFile) logoUrl = await uploadTokenMedia(logoFile, tokenAddress, "logo");

      let bannerUrl = existing?.banner_url ?? undefined;
      if (bannerFile) bannerUrl = await uploadTokenMedia(bannerFile, tokenAddress, "banner");

      const payload: Record<string, unknown> = {
        chainId: chain.chainId,
        tokenAddress,
        description: description || undefined,
        logoUrl,
        bannerUrl,
        websiteUrl: normalizeUrl(website) || undefined,
        twitterUrl: normalizeUrl(twitter) || undefined,
        telegramUrl: normalizeUrl(telegram) || undefined,
        discordUrl: normalizeUrl(discord) || undefined,
        // /api/save-metadata replaces the whole array on every call, so this
        // must always send the full intended set — omitting it wipes them.
        extraSocials: cleanExtraSocials(extraSocials),
      };

      if (isDeployer) {
        const timestamp = Date.now();
        // The same builder /api/save-metadata verifies against, or
        // verifyMessage() will never recover the deployer's own address.
        const message = buildMetadataSignPayload(chain.chainId, tokenAddress, timestamp);
        payload.signature = await signMessageAsync({ message });
        payload.timestamp = timestamp;
      } else if (adminAuth) {
        payload.adminWallet = adminAuth.wallet;
        payload.adminSignature = adminAuth.signature;
        payload.adminTimestamp = adminAuth.timestamp;
      } else {
        throw new Error("Not authorized to edit this token.");
      }

      const res = await fetch("/api/save-metadata", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Save failed");

      setSaved(true);
      setLogoFile(null);
      setBannerFile(null);
      onSaved?.();
    } catch (err: any) {
      setError(err?.message ?? "Couldn't save — try again.");
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => (canEdit ? setOpen(true) : undefined)}
          disabled={!canEdit}
          className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted border border-line rounded-full px-3 py-1.5 hover:border-silver hover:text-chrome transition-colors disabled:opacity-50 disabled:hover:border-line disabled:hover:text-muted disabled:cursor-not-allowed"
        >
          <Pencil size={12} /> Edit info
        </button>
        {!isDeployer && !adminAuth && (
          <button
            type="button"
            onClick={handleAdminUnlock}
            disabled={adminUnlocking}
            className="text-[11px] text-muted hover:text-chrome underline"
          >
            {adminUnlocking ? "Confirm in wallet…" : "Sign in as admin"}
          </button>
        )}
        {adminError && <span className="text-[11px] text-red-400">{adminError}</span>}
      </div>
    );
  }

  return (
    <Panel className="mt-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-bold text-cream">Edit project info</h3>
        <button onClick={() => setOpen(false)} className="text-xs text-muted hover:text-cream">
          Close
        </button>
      </div>
      <p className="text-[11px] text-muted mb-3">
        {isDeployer ? "Only you (the deployer) can do this" : "Only an Ignition X admin can do this"} — saving signs a message with your wallet to prove it. Logo/description/
        website/X/Telegram/Discord shown on this page itself always come from what was set on-chain at launch and
        can&rsquo;t change here — this fixes what shows on the main page&rsquo;s project cards (and the banner, which has no
        on-chain form at all) if the original save ever failed.
      </p>

      <div className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <ImagePicker label="Logo (square)" file={logoFile} onChange={setLogoFile} aspect="w-24 h-24 rounded-full mx-auto" aspectRatio={1} ratioLabel="1:1 (square)" />
          <ImagePicker label="Banner (wide)" file={bannerFile} onChange={setBannerFile} aspect="w-full h-24 rounded-lg" aspectRatio={3} ratioLabel="3:1 (wide)" />
        </div>

        <div>
          <label className="text-xs text-muted block mb-1">Description</label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-xs text-muted block mb-1">Website</label>
            <input value={website} onChange={(e) => setWebsite(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
          </div>
          <div>
            <label className="text-xs text-muted block mb-1">X (Twitter)</label>
            <input value={twitter} onChange={(e) => setTwitter(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
          </div>
          <div>
            <label className="text-xs text-muted block mb-1">Telegram</label>
            <input value={telegram} onChange={(e) => setTelegram(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
          </div>
          <div>
            <label className="text-xs text-muted block mb-1">Discord</label>
            <input value={discord} onChange={(e) => setDiscord(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
          </div>
        </div>

        {/* The same editor the create and NFT pages use. Before this, the four
            fields above were the only ones editable after launch: anything
            added at launch survived a save but could never be changed, and a
            link could never be added later at all. */}
        <ExtraSocialsEditor rows={extraSocials} onChange={setExtraSocials} />

        {error && <p className="text-xs text-red-400">{error}</p>}
        {saved && <p className="text-xs text-green-lite">Saved — the main page picks this up on its next refresh.</p>}

        <Button onClick={handleSave} disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </Panel>
  );
}
