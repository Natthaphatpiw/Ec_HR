import "server-only";

import {
  getEmployeeByLineId,
  getOrgTrialStatus,
  isDemoMode,
  listEmployeesForOrg,
  listTeamForSupervisor,
} from "@/lib/data";
import { getLiffUserIdFromCookie } from "@/lib/liff-session";
import type { Employee } from "@/lib/types";

/**
 * What the HR assistant may read for one caller. Every tool filters through
 * this: the caller's own organization only, narrowed to their team for
 * supervisors and to themselves for everyone else.
 */
export interface AgentScope {
  orgId: string;
  actor: Employee;
  level: "organization" | "team" | "self";
  /** Employees the caller may see, keyed by id. */
  members: Map<string, Employee>;
}

export async function agentScopeForEmployee(employee: Employee): Promise<AgentScope | null> {
  if (employee.account_status !== "active") return null;
  const trial = await getOrgTrialStatus(employee.org_id);
  if (!trial.ok) return null;
  const organizationLevel =
    trial.org.owner_employee_id === employee.id || employee.role === "hr" || employee.role === "executive";
  const teamLevel = !organizationLevel && (employee.is_supervisor || employee.role === "supervisor");

  let visible: Employee[];
  if (organizationLevel) {
    visible = await listEmployeesForOrg(employee.org_id);
  } else if (teamLevel) {
    const team = await listTeamForSupervisor(employee.id);
    visible = [employee, ...team.filter((member) => member.org_id === employee.org_id && member.account_status === "active")];
  } else {
    visible = [employee];
  }
  return {
    orgId: employee.org_id,
    actor: employee,
    level: organizationLevel ? "organization" : teamLevel ? "team" : "self",
    members: new Map(visible.filter((member) => member.org_id === employee.org_id).map((member) => [member.id, member])),
  };
}

/** Caller of the LINE chat bot, identified by the webhook's LINE user id. */
export async function agentScopeForLineUser(lineUserId: string | undefined): Promise<AgentScope | null> {
  if (!lineUserId) return null;
  const employee = await getEmployeeByLineId(lineUserId);
  return employee ? agentScopeForEmployee(employee) : null;
}

/**
 * Caller of the LIFF assistant tab: the verified LINE session, limited to the
 * same people the tab is shown to (supervisors, HR, executives, the owner).
 */
export async function agentScopeForLiffSession(): Promise<AgentScope | null> {
  const lineUserId = await getLiffUserIdFromCookie();
  const scope = await agentScopeForLineUser(lineUserId);
  if (!scope) return null;
  const { actor } = scope;
  const allowed = scope.level === "organization" || actor.is_supervisor || actor.role === "supervisor";
  return allowed ? scope : null;
}

/** Payroll is visible for oneself, and for everyone only at organization level. */
export function canViewPayroll(scope: AgentScope, employeeId: string): boolean {
  return employeeId === scope.actor.id || scope.level === "organization";
}

/** "Today" for attendance questions: the frozen demo day, or the Bangkok date. */
export function agentToday(): string {
  if (isDemoMode()) return "2026-05-09";
  return bangkokDate(new Date());
}

export function bangkokDate(value: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);
}

export function bangkokTime(value: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(value);
}
