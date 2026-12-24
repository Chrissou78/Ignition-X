// Shown at the top of the staking/profile page (app/[chain]/stake/page.tsx)
// to any wallet with at least one launch — a directory of paid/free support
// services a creator can order for their project. See config/creatorServices.ts
// for the actual list; this component just renders it. Every action here is
// an external link (Telegram), not a Button href — Button's href goes
// through next/link for internal routes, which isn't right for an off-site
// destination.
import { CREATOR_SERVICES } from "@/config/creatorServices";
import { Panel } from "@/components/ui/Panel";

export function CreatorServicesPanel() {
  return (
    <Panel className="space-y-4">
      <div>
        <h3 className="font-display font-bold uppercase tracking-wide text-lg">Creator services</h3>
        <p className="text-xs text-muted mt-1">Support for your project, straight from the team. More services coming soon.</p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {CREATOR_SERVICES.map((service) => (
          <div key={service.id} className="border border-line rounded-panel bg-bg/40 p-4 flex flex-col gap-2">
            <div className="flex items-start justify-between gap-2">
              <span className="font-bold">{service.name}</span>
              <span className="text-xs font-mono text-ignite shrink-0">{service.price}</span>
            </div>
            <p className="text-xs text-muted flex-1">{service.description}</p>
            <a
              href={service.fulfillment.href}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center justify-center gap-2 font-extrabold rounded-full transition-all duration-200 hover:-translate-y-0.5 px-4 py-2 text-sm bg-grad-chrome text-[#06110B] shadow-goldGlow hover:brightness-110"
            >
              {service.fulfillment.label}
            </a>
            {service.fulfillment.type === "contact" && service.fulfillment.note && (
              <p className="text-[11px] text-muted/80 italic">{service.fulfillment.note}</p>
            )}
          </div>
        ))}
      </div>
    </Panel>
  );
}
