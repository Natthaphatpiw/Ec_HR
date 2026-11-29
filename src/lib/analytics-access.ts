import "server-only";

import {
  getEmployeeByLineId,
  getOrganizationById,
  listTeamForSupervisor,
  getOrgTrialStatus,
} from "@/lib/data";
import { cookies } from "next/headers";
import { DASHBOARD_SESSION_COOKIE } from "@/lib/dashboard-auth-config";
import { getDashboardAccess } from "@/lib/dashboard-access";

import { getLiffUserIdFromCookie } from "@/lib/liff-session";
import type { Employee } from "@/lib/types";

export interface AnalyticsAccess {
  ok: true;
  orgId: string;
  employee: Employee | null;
  employeeIds?: string[];
  scope: "organization" | "team";
  readOnlyDemo: boolean;
  canViewPayroll: boolean;
}

export interface AnalyticsAccessDenied {
  ok: false;
  reason: "not_authenticated" | "inactive" | "forbidden" | "organization_not_found";
}

export async function resolveAnalyticsAccess(options: { channel?: "web" | "liff" } = {}): Promise<AnalyticsAccess | AnalyticsAccessDenied> {
  const dashboard = options.channel === "liff" ? null : await getDashboardAccess();
  if (dashboard && dashboard.source !== "demo") {
    return { ok: true, orgId: dashboard.orgId, employee: dashboard.actor,
      employeeIds: dashboard.employeeIds, scope: dashboard.scope,
      readOnlyDemo: dashboard.readOnlyDemo, canViewPayroll: dashboard.canViewPayroll };
  }
  if (options.channel !== "liff" && !dashboard && (await cookies()).get(DASHBOARD_SESSION_COOKIE)?.value) {
    return { ok: false, reason: "not_authenticated" };
  }

  const lineUserId = options.channel === "liff" ? await getLiffUserIdFromCookie() : undefined;
  if (lineUserId) {
    const employee = await getEmployeeByLineId(lineUserId);
    if (!employee) return { ok: false, reason: "not_authenticated" };
    if (employee.account_status !== "active") return { ok: false, reason: "inactive" };
    const organization = await getOrganizationById(employee.org_id);
    if (!organization) return { ok: false, reason: "organization_not_found" };
    if (!organization.is_active || !(await getOrgTrialStatus(organization.id)).ok) return { ok: false, reason: "inactive" };
    if (
      organization.owner_employee_id !== employee.id &&
      !employee.is_supervisor &&
      employee.role !== "supervisor" &&
      employee.role !== "hr" &&
      employee.role !== "executive"
    ) {
      return { ok: false, reason: "forbidden" };
    }

    if (
      employee.role === "hr" ||
      employee.role === "executive" ||
      organization.owner_employee_id === employee.id
    ) {
      return {
        ok: true,
        orgId: employee.org_id,
        employee,
        scope: "organization",
        readOnlyDemo: false,
        canViewPayroll: true,
      };
    }

    const team = await listTeamForSupervisor(employee.id);
    return {
      ok: true,
      orgId: employee.org_id,
      employee,
      employeeIds: team.map((member) => member.id),
      scope: "team",
      readOnlyDemo: false,
      canViewPayroll: false,
    };
  }

  if (dashboard?.source === "demo") {
    return { ok: true, orgId: dashboard.orgId, employee: null, scope: "organization",
      readOnlyDemo: dashboard.readOnlyDemo, canViewPayroll: dashboard.canViewPayroll };
  }
  return { ok: false, reason: "not_authenticated" };
}
