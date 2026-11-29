"use server";

import { createOvertimeRequest } from "@/lib/data";
import { notifySupervisorOfOvertime } from "@/lib/line/approvals";
import { requireLiffActor } from "@/lib/liff-actor";

const MAX_REASON_LENGTH = 500;

export interface OvertimeSubmitResult {
  ok: boolean;
  message: string;
  requestId?: string;
  notified?: boolean;
}

export async function submitOvertimeRequest(formData: FormData): Promise<OvertimeSubmitResult> {
  const actor = await requireLiffActor();
  if (!actor.ok) return { ok: false, message: actor.message };
  const employee = actor.employee;

  const date = String(formData.get("date") ?? "").trim();
  const hours = parseFloat(String(formData.get("hours") ?? "0"));
  const reason = String(formData.get("reason") ?? "").trim().slice(0, MAX_REASON_LENGTH) || null;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + "T00:00:00Z"))) {
    return { ok: false, message: "กรุณาเลือกวันที่" };
  }
  if (!Number.isFinite(hours) || hours <= 0) return { ok: false, message: "จำนวนชั่วโมงไม่ถูกต้อง" };
  if (hours > 12) return { ok: false, message: "เกินเพดาน OT (12 ชม. ต่อวัน)" };

  const req = await createOvertimeRequest({
    employee_id: employee.id,
    date,
    hours,
    reason,
  });

  const push = await notifySupervisorOfOvertime(req.id);
  if (!push.ok) {
    return {
      ok: true,
      message: `บันทึกคำขอแล้ว แต่ส่ง LINE ให้หัวหน้าไม่สำเร็จ: ${("reason" in push && push.reason) || "unknown"}`,
      requestId: req.id,
      notified: false,
    };
  }
  return {
    ok: true,
    message: "ส่งคำขอ OT ไปยังหัวหน้าเรียบร้อย",
    requestId: req.id,
    notified: true,
  };
}
