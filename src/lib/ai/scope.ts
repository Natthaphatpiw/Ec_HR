import "server-only";
import { createHash } from "crypto";
import { callAIDataRpc, isDemoMode, getEmployeeById, getOrganizationById, listEmployeesForOrg, listTeamForSupervisor } from "@/lib/data";
import type { Employee } from "@/lib/types";
import type { AgentIdentity } from "./identity";

export async function resolveAgentDataScope(identity: AgentIdentity) {
  if (!isDemoMode()) {
    const result = await callAIDataRpc<{ actorKey: string; employeeIds: string[]; canViewPayroll: boolean; fingerprint: string; timezone: string }>("ai_agent_scope", {
      p_org_id: identity.orgId, p_actor_employee_id: identity.actorEmployeeId, p_actor_kind: identity.actorKind,
      p_scope: identity.scope, p_can_view_payroll: identity.canViewPayroll,
    });
    if (result.actorKey !== identity.actorKey || !/^[a-f0-9]{32}$/.test(result.fingerprint)) throw new Error("scope_denied");
    return { employees: [] as Employee[], employeeIds: result.employeeIds, canViewPayroll: result.canViewPayroll,
      fingerprint: createHash("sha256").update(result.fingerprint).digest("hex"), actorKey: result.actorKey, timezone: result.timezone };
  }
  const org = await getOrganizationById(identity.orgId);
  if (!org || !org.is_active || (org.tier === "free" && org.trial_ends_at && Date.parse(org.trial_ends_at) < Date.now())) throw new Error("scope_denied");
  const actor = identity.actorEmployeeId ? await getEmployeeById(identity.actorEmployeeId) : undefined;
  const owner = identity.actorKind === "owner";
  if (owner && identity.actorEmployeeId && org.owner_employee_id !== identity.actorEmployeeId) throw new Error("scope_denied");
  if (!owner && (!actor || actor.org_id !== identity.orgId || actor.account_status !== "active")) throw new Error("scope_denied");
  const organizationAccess = owner || actor?.role === "hr" || actor?.role === "executive" || org.owner_employee_id === actor?.id;
  if (identity.scope === "organization" && !organizationAccess) throw new Error("scope_denied");
  if (identity.scope === "team" && !organizationAccess && !actor?.is_supervisor && actor?.role !== "supervisor") throw new Error("scope_denied");
  const actorKey = actor ? `employee:${actor.id}` : `owner:${identity.orgId}`;
  if (actorKey !== identity.actorKey) throw new Error("scope_denied");
  const employees = identity.scope === "organization"
    ? await listEmployeesForOrg(identity.orgId)
    : identity.scope === "team" && actor
      ? (await listTeamForSupervisor(actor.id)).filter((row) => row.org_id === identity.orgId)
      : actor ? [actor] : [];
  const unique = [...new Map(employees.map((employee) => [employee.id, employee])).values()];
  const canViewPayroll = identity.scope === "organization" && organizationAccess && identity.canViewPayroll;
  const fingerprint = createHash("sha256").update(JSON.stringify([identity.orgId, identity.scope, actor?.role ?? "owner", canViewPayroll, unique.map((row) => row.id).sort()])).digest("hex");
  return { employees: unique, employeeIds: unique.map((row) => row.id), canViewPayroll, fingerprint, actorKey, timezone: org.timezone };
}
