import {
  approveRegistration,
  createActionToken,
  decideContactRequest,
  decideLeaveRequest,
  decideOvertimeRequest,
  getContactRequestById,
  getEmployeeById,
  getLeaveBalance,
  getLeaveRequestById,
  getOrgTrialStatus,
  getOvertimeRequestById,
  getSupervisorForEmployee,
  listApprovalAdminsForOrg,
  listOvertimeForEmployee,
  recordNotification,
  rejectRegistration,
  revokeActionTokensForRequest,
} from "../data";
import type { ActionTokenKind, Employee } from "../types";
import { pushFlex } from "./client";
import {
  buildContactApprovalCard,
  buildDecisionResultCard,
  buildLeaveApprovalCard,
  buildOvertimeApprovalCard,
  buildRegistrationReviewCard,
} from "./flex";

// =========================================================================
// Notify supervisor on a NEW request — sends the approval card with buttons
// =========================================================================

/**
 * Who receives a new request card. The supervisor recorded on the request,
 * as long as they are still an active member of the requester's organization
 * and reachable on LINE; otherwise the organization's active reviewers (HR,
 * supervisors, owner), never the requester. A card is never sent to someone
 * who could not act on it, so request details do not leak to former staff.
 */
async function requestReviewer(
  employeeId: string,
  supervisorId: string | null,
): Promise<{ ok: true; employee: Employee; supervisor: Employee } | { ok: false; reason: string }> {
  if (!supervisorId) return { ok: false, reason: "no supervisor" };
  const employee = await getEmployeeById(employeeId);
  if (!employee) return { ok: false, reason: "employee not found" };
  const assigned = await getEmployeeById(supervisorId);
  if (
    assigned &&
    assigned.id !== employee.id &&
    assigned.account_status === "active" &&
    assigned.org_id === employee.org_id &&
    assigned.line_user_id
  ) {
    return { ok: true, employee, supervisor: assigned };
  }
  const fallback = (await listApprovalAdminsForOrg(employee.org_id)).find((admin) => admin.id !== employee.id);
  return fallback ? { ok: true, employee, supervisor: fallback } : { ok: false, reason: "missing line user id" };
}

export async function notifySupervisorOfLeave(requestId: string) {
  const req = await getLeaveRequestById(requestId);
  if (!req) return { ok: false, reason: "request not found" };
  const reviewer = await requestReviewer(req.employee_id, req.supervisor_id);
  if (!reviewer.ok) return { ok: false, reason: reviewer.reason };
  const { employee, supervisor } = reviewer;
  if (!supervisor.line_user_id) return { ok: false, reason: "missing line user id" };
  const approve = await createActionToken({
    action: "approve",
    kind: "leave",
    request_id: requestId,
    intended_user_id: supervisor.id,
  });
  const reject = await createActionToken({
    action: "reject",
    kind: "leave",
    request_id: requestId,
    intended_user_id: supervisor.id,
  });
  const balance = await getLeaveBalance(employee.id);
  const card = buildLeaveApprovalCard({
    request: req,
    employee,
    balance,
    approveToken: approve.token,
    rejectToken: reject.token,
  });
  const res = await pushFlex(supervisor.line_user_id, card);
  if (!res.ok) {
    const detail =
      typeof res.message === "string" ? res.message :
      typeof res.status === "number" ? `LINE API ${res.status}` :
      "LINE push failed";
    console.error("[approvals] push failed", { supervisor_id: supervisor.id, detail });
    return { ok: false, reason: detail, supervisor };
  }
  return { ok: true, supervisor, res };
}

export async function notifySupervisorOfOvertime(requestId: string) {
  const req = await getOvertimeRequestById(requestId);
  if (!req) return { ok: false, reason: "request not found" };
  const reviewer = await requestReviewer(req.employee_id, req.supervisor_id);
  if (!reviewer.ok) return { ok: false, reason: reviewer.reason };
  const { employee, supervisor } = reviewer;
  if (!supervisor.line_user_id) return { ok: false, reason: "missing line user id" };
  const approve = await createActionToken({
    action: "approve",
    kind: "overtime",
    request_id: requestId,
    intended_user_id: supervisor.id,
  });
  const reject = await createActionToken({
    action: "reject",
    kind: "overtime",
    request_id: requestId,
    intended_user_id: supervisor.id,
  });
  const monthKey = req.date.slice(0, 7);
  const otHistory = await listOvertimeForEmployee(employee.id);
  const monthlyOvertimeHours = otHistory
    .filter((o) => o.status === "approved" && o.date.startsWith(monthKey))
    .reduce((acc, o) => acc + Number(o.hours), 0);
  const card = buildOvertimeApprovalCard({
    request: req,
    employee,
    monthlyOvertimeHours,
    approveToken: approve.token,
    rejectToken: reject.token,
  });
  const res = await pushFlex(supervisor.line_user_id, card);
  if (!res.ok) {
    const detail =
      typeof res.message === "string" ? res.message :
      typeof res.status === "number" ? `LINE API ${res.status}` :
      "LINE push failed";
    console.error("[approvals] push failed", { supervisor_id: supervisor.id, detail });
    return { ok: false, reason: detail, supervisor };
  }
  return { ok: true, supervisor, res };
}

export async function notifySupervisorOfContact(requestId: string) {
  const req = await getContactRequestById(requestId);
  if (!req) return { ok: false, reason: "request not found" };
  const reviewer = await requestReviewer(req.employee_id, req.supervisor_id);
  if (!reviewer.ok) return { ok: false, reason: reviewer.reason };
  const { employee, supervisor } = reviewer;
  if (!supervisor.line_user_id) return { ok: false, reason: "missing line user id" };
  const approve = await createActionToken({
    action: "approve",
    kind: "contact",
    request_id: requestId,
    intended_user_id: supervisor.id,
  });
  const reject = await createActionToken({
    action: "reject",
    kind: "contact",
    request_id: requestId,
    intended_user_id: supervisor.id,
  });
  const card = buildContactApprovalCard({
    request: req,
    employee,
    approveToken: approve.token,
    rejectToken: reject.token,
  });
  const res = await pushFlex(supervisor.line_user_id, card);
  if (!res.ok) {
    const detail =
      typeof res.message === "string" ? res.message :
      typeof res.status === "number" ? `LINE API ${res.status}` :
      "LINE push failed";
    console.error("[approvals] push failed", { supervisor_id: supervisor.id, detail });
    return { ok: false, reason: detail, supervisor };
  }
  return { ok: true, supervisor, res };
}

export async function notifyHrOfRegistration(employeeId: string, hrTargets: Employee[]) {
  const employee = await getEmployeeById(employeeId);
  if (!employee) return { ok: false, reason: "employee not found" };
  for (const hr of hrTargets) {
    if (!hr.line_user_id) continue;
    const approve = await createActionToken({
      action: "approve",
      kind: "registration",
      request_id: employeeId,
      intended_user_id: hr.id,
    });
    const reject = await createActionToken({
      action: "reject",
      kind: "registration",
      request_id: employeeId,
      intended_user_id: hr.id,
    });
    const card = buildRegistrationReviewCard({
      employee,
      approveToken: approve.token,
      rejectToken: reject.token,
    });
    await pushFlex(hr.line_user_id, card);
  }
  return { ok: true };
}

// =========================================================================
// Who may decide: the person pressing a card button must still be an active
// member of the requester's organization, and that organization must be in
// good standing. The single-use token already pins the intended approver.
// =========================================================================

export type ApproverCheck = { ok: true; approver: Employee } | { ok: false; reason: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requestSubjectId(kind: ActionTokenKind, requestId: string): Promise<string | undefined> {
  switch (kind) {
    case "leave":
      return (await getLeaveRequestById(requestId))?.employee_id;
    case "overtime":
      return (await getOvertimeRequestById(requestId))?.employee_id;
    case "contact":
      return (await getContactRequestById(requestId))?.employee_id;
    case "registration":
      // Registration cards carry the applicant's own employee id.
      return requestId;
  }
}

export async function authorizeApprover(
  kind: ActionTokenKind,
  requestId: string,
  approverId: string | null | undefined,
): Promise<ApproverCheck> {
  if (!approverId || !UUID_PATTERN.test(approverId)) {
    return { ok: false, reason: "บัญชี LINE นี้ไม่ได้เป็นผู้อนุมัติในระบบ" };
  }
  const approver = await getEmployeeById(approverId);
  if (!approver || approver.account_status !== "active") {
    return { ok: false, reason: "บัญชีของคุณไม่มีสิทธิ์อนุมัติแล้ว" };
  }
  const subjectId = await requestSubjectId(kind, requestId);
  const subject = subjectId ? await getEmployeeById(subjectId) : undefined;
  if (!subject) return { ok: false, reason: "ไม่พบคำขอนี้ในระบบ" };
  if (subject.org_id !== approver.org_id) return { ok: false, reason: "คำขอนี้ไม่ได้อยู่ในองค์กรของคุณ" };
  const trial = await getOrgTrialStatus(approver.org_id);
  if (!trial.ok) {
    return {
      ok: false,
      reason: trial.reason === "deactivated"
        ? "องค์กรถูกระงับการใช้งาน กรุณาติดต่อทีมงาน"
        : "ครบกำหนดทดลองใช้แล้ว กรุณาติดต่อทีมงานเพื่อใช้งานต่อ",
    };
  }
  return { ok: true, approver };
}

// =========================================================================
// Apply a decision and notify the employee (called from postback / FSM)
// =========================================================================

interface DecisionApplied {
  ok: true;
  kind: ActionTokenKind;
  status: "approved" | "rejected";
  notified: boolean;
}

interface DecisionFailed {
  ok: false;
  reason: string;
}

export async function applyDecision(
  kind: ActionTokenKind,
  requestId: string,
  decision: "approved" | "rejected",
  approverId: string,
  reason?: string | null,
): Promise<DecisionApplied | DecisionFailed> {
  const authorized = await authorizeApprover(kind, requestId, approverId);
  if (!authorized.ok) return { ok: false, reason: authorized.reason };

  if (kind === "leave") {
    const updated = await decideLeaveRequest(requestId, decision, approverId, reason);
    if (!updated) return { ok: false, reason: ALREADY_DECIDED };
    await revokeActionTokensForRequest(kind, requestId);
    const employee = await getEmployeeById(updated.employee_id);
    if (!employee?.line_user_id) {
      return { ok: true, kind, status: decision, notified: false };
    }
    const card = buildDecisionResultCard({
      kind,
      status: decision,
      title: leaveTypeFormal(updated.leave_type),
      detail: `${updated.start_date} ถึง ${updated.end_date} รวม ${updated.days} วัน`,
      reason: updated.decision_reason,
      referenceId: updated.id,
      actionUrl: scheduleDeepLink(),
    });
    await pushFlex(employee.line_user_id, card);
    await recordNotification(
      employee.id,
      `leave_${decision}`,
      `คำขอลาของคุณ${decision === "approved" ? "ได้รับอนุมัติ" : "ไม่ได้รับอนุมัติ"}`,
    );
    return { ok: true, kind, status: decision, notified: true };
  }

  if (kind === "overtime") {
    const updated = await decideOvertimeRequest(requestId, decision, approverId, reason);
    if (!updated) return { ok: false, reason: ALREADY_DECIDED };
    await revokeActionTokensForRequest(kind, requestId);
    const employee = await getEmployeeById(updated.employee_id);
    if (!employee?.line_user_id) {
      return { ok: true, kind, status: decision, notified: false };
    }
    const card = buildDecisionResultCard({
      kind,
      status: decision,
      title: "ทำงานล่วงเวลา",
      detail: `${updated.date} จำนวน ${updated.hours} ชั่วโมง`,
      reason: updated.decision_reason,
      referenceId: updated.id,
      actionUrl: scheduleDeepLink(),
    });
    await pushFlex(employee.line_user_id, card);
    await recordNotification(
      employee.id,
      `ot_${decision}`,
      `คำขอ OT ของคุณ${decision === "approved" ? "ได้รับอนุมัติ" : "ไม่ได้รับอนุมัติ"}`,
    );
    return { ok: true, kind, status: decision, notified: true };
  }

  if (kind === "contact") {
    const updated = await decideContactRequest(requestId, decision, approverId, reason);
    if (!updated) return { ok: false, reason: ALREADY_DECIDED };
    await revokeActionTokensForRequest(kind, requestId);
    const employee = await getEmployeeById(updated.employee_id);
    if (!employee?.line_user_id) {
      return { ok: true, kind, status: decision, notified: false };
    }
    const card = buildDecisionResultCard({
      kind,
      status: decision,
      title: "นัดหมายเข้าพบหัวหน้างาน",
      detail: `${updated.requested_date} เวลา ${updated.time_start.slice(0,5)} – ${updated.time_end.slice(0,5)}`,
      reason: updated.decision_reason,
      referenceId: updated.id,
    });
    await pushFlex(employee.line_user_id, card);
    await recordNotification(
      employee.id,
      `contact_${decision}`,
      `คำขอเข้าพบของคุณ${decision === "approved" ? "ถูกตอบรับ" : "ถูกปฏิเสธ"}`,
    );
    return { ok: true, kind, status: decision, notified: true };
  }

  if (kind === "registration") {
    if (decision === "approved") {
      // For registration, supervisor still needs to fill role/code via dashboard.
      // Postback "approve" is a fast-track that auto-assigns a code. Do NOT pass
      // a role — approveRegistration preserves the applicant's existing role so
      // approving a pending supervisor doesn't demote them to 'employee'.
      const code = await nextEmployeeCode();
      const updated = await approveRegistration(requestId, approverId, {
        employee_code: code,
      });
      if (!updated) return { ok: false, reason: ALREADY_DECIDED };
      await revokeActionTokensForRequest(kind, requestId);
      if (!updated.line_user_id) {
        return { ok: true, kind, status: decision, notified: false };
      }
      const card = buildDecisionResultCard({
        kind,
        status: "approved",
        title: "ใบสมัครพนักงานใหม่",
        detail: `ยินดีต้อนรับเข้าสู่องค์กร รหัสพนักงานของคุณคือ ${code}`,
        referenceId: updated.id,
        actionUrl: appHome(),
      });
      await pushFlex(updated.line_user_id, card);
      return { ok: true, kind, status: decision, notified: true };
    }
    const updated = await rejectRegistration(requestId, approverId, reason ?? "ไม่ระบุเหตุผล");
    if (!updated) return { ok: false, reason: ALREADY_DECIDED };
    await revokeActionTokensForRequest(kind, requestId);
    if (!updated.line_user_id) {
      return { ok: true, kind, status: decision, notified: false };
    }
    const card = buildDecisionResultCard({
      kind,
      status: "rejected",
      title: "ใบสมัครพนักงานใหม่",
      detail: "ฝ่ายทรัพยากรบุคคลได้พิจารณาแล้ว ยังไม่สามารถรับเข้าทำงานในขณะนี้",
      reason: updated.rejection_reason,
      referenceId: updated.id,
    });
    await pushFlex(updated.line_user_id, card);
    return { ok: true, kind, status: decision, notified: true };
  }

  return { ok: false, reason: "unknown kind" };
}

const ALREADY_DECIDED = "คำขอนี้ถูกพิจารณาไปแล้ว";

async function nextEmployeeCode(): Promise<string> {
  const { listEmployees } = await import("../data");
  const all = await listEmployees();
  const codes = all
    .map((e) => e.employee_code)
    .filter((c): c is string => !!c && /^EMP\d+$/.test(c))
    .map((c) => parseInt(c.slice(3), 10));
  const max = codes.length ? Math.max(...codes) : 0;
  return `EMP${String(max + 1).padStart(3, "0")}`;
}

function leaveTypeFormal(t: string): string {
  switch (t) {
    case "annual":    return "ลาพักร้อน";
    case "sick":      return "ลาเนื่องจากเจ็บป่วย";
    case "maternity": return "ลาคลอด";
    case "personal":  return "ลากิจ";
    default:          return t;
  }
}

function scheduleDeepLink(): string {
  const liffId = process.env.NEXT_PUBLIC_LIFF_ID_ATTENDANCE;
  if (liffId) return `https://liff.line.me/${liffId}/schedule`;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://ec-hr-one.vercel.app";
  return `${appUrl.replace(/\/$/, "")}/liff/my-attendance/schedule`;
}

function appHome(): string {
  const liffId = process.env.NEXT_PUBLIC_LIFF_ID_CHECKIN;
  if (liffId) return `https://liff.line.me/${liffId}`;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://ec-hr-one.vercel.app";
  return `${appUrl.replace(/\/$/, "")}/liff`;
}

// Re-export for convenience
export { getSupervisorForEmployee };
