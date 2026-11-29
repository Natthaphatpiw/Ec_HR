import "server-only";

import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { DASHBOARD_SESSION_COOKIE, getDashboardAuthState } from "@/lib/dashboard-auth-config";
import { getDashboardSession } from "@/lib/dashboard-session";
import { getDefaultOrganizationId, getEmployeeById, getOrganizationById, getOrgTrialStatus, isDemoMode, listTeamForSupervisor } from "@/lib/data";
import { shouldUseDemoWorkforceSource } from "@/lib/demo-workforce";
import type { Employee, Organization } from "@/lib/types";

export interface DashboardAccess {
  source: "line" | "legacy-owner" | "demo";
  actor: Employee | null;
  organization: Organization;
  orgId: string;
  scope: "organization" | "team";
  employeeIds?: string[];
  readOnlyDemo: boolean;
  canViewPayroll: boolean;
  canManageOrganization: boolean;
}

export async function dashboardAccessForEmployee(employee: Employee): Promise<DashboardAccess | null> {
  if (process.env.NODE_ENV === "production" && isDemoMode()) return null;
  if (employee.account_status !== "active") return null;
  const organization = await getOrganizationById(employee.org_id);
  if (!organization || !organization.is_active || !(await getOrgTrialStatus(organization.id)).ok) return null;
  const owner = organization.owner_employee_id === employee.id;
  const organizationScope = owner || employee.role === "hr" || employee.role === "executive";
  if (!organizationScope && !employee.is_supervisor && employee.role !== "supervisor") return null;
  const team = organizationScope ? undefined : await listTeamForSupervisor(employee.id);
  return {
    source: "line", actor: employee, organization, orgId: organization.id,
    scope: organizationScope ? "organization" : "team",
    employeeIds: team?.filter((member) => member.org_id === organization.id).map((member) => member.id),
    readOnlyDemo: false,
    canViewPayroll: organizationScope,
    canManageOrganization: owner || employee.role === "hr",
  };
}

export const getDashboardAccess = cache(async (): Promise<DashboardAccess | null> => {
  if (process.env.NODE_ENV === "production" && isDemoMode()) return null;
  const session = await getDashboardSession();
  if (session?.role === "member") {
    const actor = await getEmployeeById(session.sub);
    if (!actor || actor.org_id !== session.orgId) return null;
    return dashboardAccessForEmployee(actor);
  }
  const cookieStore = await cookies();
  // An expired or invalid cookie must never turn into a demo identity.
  if (!session && cookieStore.get(DASHBOARD_SESSION_COOKIE)?.value) return null;
  const demoAllowed = process.env.NODE_ENV !== "production" && process.env.DEMO_MODE === "true" &&
    isDemoMode() && getDashboardAuthState().status === "disabled";
  if (!session && !demoAllowed) return null;
  if (session?.role === "owner" && process.env.NODE_ENV === "production" && !process.env.DASHBOARD_ORG_ID?.trim()) return null;
  const orgId = getDefaultOrganizationId();
  const organization = await getOrganizationById(orgId);
  if (!organization || !organization.is_active || !(await getOrgTrialStatus(orgId)).ok) return null;
  const readOnlyDemo = shouldUseDemoWorkforceSource(orgId) && !isDemoMode();
  return {
    source: session ? "legacy-owner" : "demo", actor: null, organization, orgId,
    scope: "organization", readOnlyDemo, canViewPayroll: true, canManageOrganization: !readOnlyDemo,
  };
});

export async function requireDashboardAccess(): Promise<DashboardAccess> {
  const access = await getDashboardAccess();
  if (!access) redirect("/login?error=access");
  return access;
}
