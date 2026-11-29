import { redirect } from "next/navigation";
import { requireDashboardAccess } from "@/lib/dashboard-access";

/** Keep legacy bookmarks working while the source-backed report lives at the analytics route. */
export default async function ReportsPage() {
  await requireDashboardAccess();
  redirect("/dashboard/analytics");
}
