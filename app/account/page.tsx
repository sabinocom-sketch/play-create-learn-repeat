import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AccountPanel } from "@/components/auth/account-panel";
import { getAuth } from "@/lib/auth";
import { authCapabilities } from "@/lib/auth-config";
import { getUserLicenses } from "@/src/services/licenses";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/login?returnTo=/account");
  const licenses = await getUserLicenses(session.user.id);
  const libraryCounts = {
    play: licenses.filter((item) => item.category === "play").length,
    create: licenses.filter((item) => item.category === "create").length,
    learn: licenses.filter((item) => item.category === "learn").length,
  };
  return <AccountPanel name={session.user.name} email={session.user.email} googleEnabled={authCapabilities.google} libraryCounts={libraryCounts}/>;
}
