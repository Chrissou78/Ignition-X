import { redirect } from "next/navigation";
import { chains } from "@/config/chains";

export default function RootPage() {
  redirect(`/${chains[0].slug}`);
}
