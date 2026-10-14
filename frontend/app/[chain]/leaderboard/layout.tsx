import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("leaderboard", "leaderboard");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
