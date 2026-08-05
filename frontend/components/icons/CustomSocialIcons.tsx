// components/icons/CustomSocialIcons.tsx
// Small fixed icon set for the "custom" social-link option (a platform not
// in SOCIAL_PLATFORMS' fixed list) — generic lucide marks rather than exact
// brand logos, since a custom entry could be literally anything the user
// wants to link (a Discord alternative, a blog, a Linktree, etc.).
import {
  Globe, Link2, MessageCircle, Send, Video, Music2, Camera, BookOpen, Users, Star, Rss, Mail,
  type LucideIcon,
} from "lucide-react";

export const CUSTOM_SOCIAL_ICON_IDS = [
  "globe", "link", "message", "send", "video", "music", "camera", "book", "users", "star", "rss", "mail",
] as const;
export type CustomSocialIconId = (typeof CUSTOM_SOCIAL_ICON_IDS)[number];

const ICONS: Record<CustomSocialIconId, LucideIcon> = {
  globe: Globe, link: Link2, message: MessageCircle, send: Send, video: Video, music: Music2,
  camera: Camera, book: BookOpen, users: Users, star: Star, rss: Rss, mail: Mail,
};

export function CustomSocialIcon({ id, size = 14 }: { id: CustomSocialIconId | string; size?: number }) {
  const Icon = ICONS[id as CustomSocialIconId] ?? Link2;
  return <Icon size={size} />;
}
