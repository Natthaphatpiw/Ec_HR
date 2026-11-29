import "server-only";

import { getEmployeeByLineId, getOrgTrialStatus, listTeamForSupervisor } from "@/lib/data";
import { getLiffUserIdFromCookie } from "@/lib/liff-session";
import type { Employee, Organization } from "@/lib/types";

export type LiffActor =
  | { ok: true; employee: Employee; organization: Organization }
  | {
      ok: false;
      reason: "session" | "unregistered" | "inactive" | "expired" | "deactivated";
      message: string;
    };

/**
 * The only way a LIFF server action learns who is calling.
 *
 * Server actions are public POST endpoints, so an id sent by the browser
 * (LINE user id, employee id, supervisor id) is never trusted. The caller is
 * the LINE user in the verified session cookie, and they must be an active
 * employee of an organization whose trial or plan is still valid.
 */
export async function requireLiffActor(): Promise<LiffActor> {
  const lineUserId = await getLiffUserIdFromCookie();
  if (!lineUserId) {
    return {
      ok: false,
      reason: "session",
      message: "เซสชัน LINE หมดอายุ กรุณาปิดหน้านี้แล้วเปิดจาก LINE อีกครั้ง",
    };
  }
  const employee = await getEmployeeByLineId(lineUserId);
  if (!employee) {
    return {
      ok: false,
      reason: "unregistered",
      message: "ยังไม่พบบัญชีพนักงาน กรุณาลงทะเบียนผ่านลิงก์คำเชิญก่อน",
    };
  }
  if (employee.account_status !== "active") {
    return {
      ok: false,
      reason: "inactive",
      message: "บัญชียังไม่ได้รับอนุมัติ กรุณารอหัวหน้าหรือ HR อนุมัติก่อน",
    };
  }
  const trial = await getOrgTrialStatus(employee.org_id);
  if (!trial.ok) {
    return trial.reason === "deactivated"
      ? {
          ok: false,
          reason: "deactivated",
          message: "บัญชีองค์กรนี้ถูกระงับการใช้งาน กรุณาติดต่อทีมงาน",
        }
      : {
          ok: false,
          reason: "expired",
          message: "ครบกำหนดทดลองใช้แล้ว กรุณาติดต่อทีมงานเพื่อใช้งานต่อ",
        };
  }
  return { ok: true, employee, organization: trial.org };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids from the browser are checked for shape before they reach a query. */
export function isRecordId(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

/**
 * Active members of the supervisor's own organization who report to them.
 * Rows from other organizations (for example an applicant who re-applied
 * elsewhere) and pending or rejected applicants are never part of the team.
 */
export async function activeTeamOf(supervisor: Employee): Promise<Employee[]> {
  const team = await listTeamForSupervisor(supervisor.id);
  return team.filter(
    (member) =>
      member.id !== supervisor.id &&
      member.org_id === supervisor.org_id &&
      member.account_status === "active",
  );
}
