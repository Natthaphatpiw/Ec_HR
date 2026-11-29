import "server-only";

import { getDashboardAccess } from "@/lib/dashboard-access";
import { getEmployeeById, getEmployeeByLineId, getOrganizationById, getOrgTrialStatus, isDemoMode, listTeamForSupervisor } from "@/lib/data";
import { getLiffUserIdFromCookie } from "@/lib/liff-session";
import type { Employee } from "@/lib/types";

export interface AgentIdentity {
  orgId: string;
  actorEmployeeId: string | null;
  actorKind: "employee" | "owner";
  actorKey: string;
  scope: "organization" | "team" | "self";
  employeeIds?: string[];
  canViewPayroll: boolean;
  channel: "web" | "liff" | "line";
}

async function identityForEmployee(employee: Employee, channel: AgentIdentity["channel"]): Promise<AgentIdentity | null> {
  if (process.env.NODE_ENV === "production" && isDemoMode()) return null;
  if (employee.account_status !== "active") return null;
  const organization = await getOrganizationById(employee.org_id);
  if (!organization?.is_active || !(await getOrgTrialStatus(employee.org_id)).ok) return null;
  const organizationScope = organization.owner_employee_id === employee.id || employee.role === "hr" || employee.role === "executive";
  const teamScope = !organizationScope && (employee.is_supervisor || employee.role === "supervisor");
  // The assistant is for people who manage others: the owner, HR, executives
  // and supervisors. Other employees use the LIFF pages for their own data,
  // which also keeps a trial's small credit pool for the people evaluating it.
  if (!organizationScope && !teamScope) return null;
  const scope = organizationScope ? "organization" : teamScope ? "team" : "self";
  const employeeIds = organizationScope ? undefined : teamScope
    ? (await listTeamForSupervisor(employee.id)).filter((member) => member.org_id === employee.org_id).map((member) => member.id)
    : [employee.id];
  return { orgId: employee.org_id, actorEmployeeId: employee.id, actorKind: "employee",
    actorKey: `employee:${employee.id}`, scope, employeeIds, canViewPayroll: scope !== "team", channel };
}

export async function identityForLineUser(lineUserId: string): Promise<AgentIdentity | null> {
  if (!/^U[0-9a-f]{32}$/i.test(lineUserId)) return null;
  const employee = await getEmployeeByLineId(lineUserId);
  return employee ? identityForEmployee(employee, "line") : null;
}

export async function resolveWebAgentIdentity(channel: "web" | "liff" = "web"): Promise<AgentIdentity | null> {
  if (channel === "liff") {
    const lineUserId = await getLiffUserIdFromCookie();
    const employee = lineUserId ? await getEmployeeByLineId(lineUserId) : null;
    return employee ? identityForEmployee(employee, "liff") : null;
  }
  const access = await getDashboardAccess();
  if (!access) return null;
  if (access.actor) return identityForEmployee(access.actor, "web");
  const owner = access.organization.owner_employee_id ? await getEmployeeById(access.organization.owner_employee_id) : null;
  if (owner?.org_id === access.orgId && owner.account_status === "active") return identityForEmployee(owner, "web");
  return { orgId: access.orgId, actorEmployeeId: null, actorKind: "owner", actorKey: `owner:${access.orgId}`,
    scope: "organization", canViewPayroll: true, channel: "web" };
}
