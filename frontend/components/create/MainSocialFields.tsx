// The four socials that live on-chain in TokenInfo.socials, each with its
// platform's icon so the grid scans at a glance.
import { Globe } from "lucide-react";
import { XIcon, TelegramIcon, DiscordIcon } from "@/components/icons/BrandIcons";

const input =
  "w-full bg-transparent border border-line rounded-lg pl-9 pr-3 py-2 text-sm outline-none focus:border-silver transition-colors disabled:opacity-60";

export interface MainSocials { website: string; twitter: string; telegram: string; discord: string }

type Icon = React.ComponentType<{ size?: number; className?: string }>;

const FIELDS: { key: keyof MainSocials; placeholder: string; Icon: Icon }[] = [
  { key: "website", placeholder: "Website", Icon: Globe },
  { key: "twitter", placeholder: "X / Twitter", Icon: XIcon },
  { key: "telegram", placeholder: "Telegram", Icon: TelegramIcon },
  { key: "discord", placeholder: "Discord", Icon: DiscordIcon },
];

export function MainSocialFields({
  value, onChange, disabled,
}: {
  value: MainSocials;
  onChange: (patch: Partial<MainSocials>) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {FIELDS.map(({ key, placeholder, Icon }) => (
        <label key={key} className="relative block">
          <Icon size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
          <input
            className={input}
            placeholder={placeholder}
            aria-label={placeholder}
            value={value[key]}
            onChange={(e) => onChange({ [key]: e.target.value })}
            disabled={disabled}
          />
        </label>
      ))}
    </div>
  );
}
