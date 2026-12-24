"use client";
// Whether the connected wallet is an admin, asked of the server (/api/admin/is-admin) so the admin list is never
// published in the browser bundle. A UX hint for auto sign-in only; the server re-checks every admin call.
import { useQuery } from "@tanstack/react-query";

export function useIsAdminWallet(wallet: string | undefined | null): boolean {
  const { data } = useQuery({
    queryKey: ["isAdminWallet", wallet?.toLowerCase()],
    queryFn: async () => {
      const res = await fetch(`/api/admin/is-admin?wallet=${encodeURIComponent(wallet!)}`);
      if (!res.ok) return false;
      return Boolean(((await res.json()) as { admin?: boolean }).admin);
    },
    enabled: Boolean(wallet),
    staleTime: 10 * 60_000,
  });
  return Boolean(wallet) && data === true;
}
