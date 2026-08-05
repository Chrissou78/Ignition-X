import { redirect } from "next/navigation";

// Merged into /admin (single sign-in covers both "folders" now) — this
// only exists so a bookmarked/shared /admin/contracts link still lands
// somewhere real instead of 404ing.
export default function AdminContractsRedirect() {
  redirect("/admin");
}
