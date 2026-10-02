// One numbered section of the create form. The number is the order a
// creator fills things in, not decoration — it is what makes a long form
// read as three short ones.
import { Panel } from "@/components/ui/Panel";

// Panel lifts and glows on hover, which suits a card you click through to
// somewhere. A form section is somewhere you type, and a box that jumps 4px
// every time the pointer crosses it is distracting, so the lift is cancelled
// here and only the border highlight is kept.
export const STILL_PANEL = "hover:!translate-y-0 hover:!shadow-none";

export function FormSection({ n, title, hint, children }: { n: number; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <Panel className={STILL_PANEL}>
      <div className="flex items-start gap-3 mb-5">
        <span className="w-7 h-7 shrink-0 rounded-full border border-silver/50 text-chrome text-sm font-black flex items-center justify-center">
          {n}
        </span>
        <div className="min-w-0 pt-0.5">
          <h2 className="font-display font-black uppercase tracking-wide text-lg leading-none">{title}</h2>
          {hint && <p className="text-xs text-muted mt-1.5">{hint}</p>}
        </div>
      </div>
      <div className="space-y-5">{children}</div>
    </Panel>
  );
}
