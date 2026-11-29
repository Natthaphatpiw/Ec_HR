import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkforceAssistantProvider } from "@/components/dashboard/workforce-assistant";
import { requireDashboardAccess } from "@/lib/dashboard-access";
import { getEmployeeName } from "@/lib/data";
import { dashboardReferenceDate } from "@/lib/dashboard-monitoring";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const access = await requireDashboardAccess();
  const referenceDate = dashboardReferenceDate(access);
  const identity = {
    displayName: access.actor ? getEmployeeName(access.actor, "th") : "ผู้ดูแลองค์กร",
    organizationName: access.organization.business_name || access.organization.name,
    scope: access.scope,
    canViewPayroll: access.canViewPayroll,
    canManageOrganization: access.canManageOrganization,
    readOnlyDemo: access.readOnlyDemo,
  };

  return (
    <WorkforceAssistantProvider referenceDate={referenceDate}>
      <DashboardShell identity={identity}>{children}</DashboardShell>
    </WorkforceAssistantProvider>
  );
}
