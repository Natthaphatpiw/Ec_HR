"use server";

import { createLeaveRequest, getLeaveBalance } from "@/lib/data";
import { notifySupervisorOfLeave } from "@/lib/line/approvals";
import { requireLiffActor } from "@/lib/liff-actor";
import type { LeaveType } from "@/lib/types";

const LEAVE_TYPES: readonly LeaveType[] = ["annual", "sick", "maternity", "personal"];
const MAX_LEAVE_DAYS = 120;
const MAX_REASON_LENGTH = 500;

export interface LeaveSubmitResult {
  ok: boolean;
  message: string;
  requestId?: string;
  notified?: boolean;
}

export async function submitLeaveRequest(formData: FormData): Promise<LeaveSubmitResult> {
  const actor = await requireLiffActor();
  if (!actor.ok) return { ok: false, message: actor.message };
  const employee = actor.employee;

  const leaveType = String(formData.get("leaveType") ?? "annual") as LeaveType;
  const startDate = String(formData.get("startDate") ?? "").trim();
  const endDate = String(formData.get("endDate") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim().slice(0, MAX_REASON_LENGTH) || null;

  if (!LEAVE_TYPES.includes(leaveType)) return { ok: false, message: "ประเภทการลาไม่ถูกต้อง" };
  if (!isIsoDate(startDate) || !isIsoDate(endDate)) return { ok: false, message: "กรุณาเลือกวันที่" };
  if (endDate < startDate) return { ok: false, message: "วันสิ้นสุดต้องไม่น้อยกว่าวันเริ่ม" };

  const days = diffDays(startDate, endDate) + 1;
  if (days > MAX_LEAVE_DAYS) return { ok: false, message: `ลาได้ครั้งละไม่เกิน ${MAX_LEAVE_DAYS} วัน` };

  const req = await createLeaveRequest({
    employee_id: employee.id,
    leave_type: leaveType,
    start_date: startDate,
    end_date: endDate,
    days,
    reason,
  });

  const push = await notifySupervisorOfLeave(req.id);
  if (!push.ok) {
    // Surface so the user knows the LINE step failed (request still saved).
    return {
      ok: true,
      message: `บันทึกคำขอแล้ว แต่ส่ง LINE ให้หัวหน้าไม่สำเร็จ: ${("reason" in push && push.reason) || "unknown"}`,
      requestId: req.id,
      notified: false,
    };
  }
  return {
    ok: true,
    message: "ส่งคำขอไปยังหัวหน้าเรียบร้อย",
    requestId: req.id,
    notified: true,
  };
}

/** Leave balance of the signed-in employee. */
export async function fetchMyLeaveBalance() {
  const actor = await requireLiffActor();
  if (!actor.ok) return null;
  return getLeaveBalance(actor.employee.id);
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + "T00:00:00Z"));
}

function diffDays(a: string, b: string): number {
  const t1 = Date.parse(a + "T00:00:00Z");
  const t2 = Date.parse(b + "T00:00:00Z");
  return Math.round((t2 - t1) / 86400000);
}
