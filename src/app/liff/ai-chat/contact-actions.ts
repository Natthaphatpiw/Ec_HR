"use server";

import { createContactRequest } from "@/lib/data";
import { notifySupervisorOfContact } from "@/lib/line/approvals";
import { requireLiffActor } from "@/lib/liff-actor";

const MAX_REASON_LENGTH = 500;

export interface ContactSubmitResult {
  ok: boolean;
  message: string;
  requestId?: string;
  notified?: boolean;
}

export async function submitContactRequest(formData: FormData): Promise<ContactSubmitResult> {
  const actor = await requireLiffActor();
  if (!actor.ok) return { ok: false, message: actor.message };
  const employee = actor.employee;

  const date = String(formData.get("date") ?? "").trim();
  const timeStart = String(formData.get("timeStart") ?? "").trim();
  const timeEnd = String(formData.get("timeEnd") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim().slice(0, MAX_REASON_LENGTH);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + "T00:00:00Z"))) {
    return { ok: false, message: "กรุณาเลือกวันที่" };
  }
  if (!isClockTime(timeStart) || !isClockTime(timeEnd)) return { ok: false, message: "กรุณาระบุช่วงเวลา" };
  if (timeEnd <= timeStart) return { ok: false, message: "เวลาสิ้นสุดต้องมากกว่าเวลาเริ่ม" };
  if (reason.length < 5) return { ok: false, message: "กรุณาระบุเหตุผลให้ชัดเจน (อย่างน้อย 5 ตัวอักษร)" };

  const req = await createContactRequest({
    employee_id: employee.id,
    requested_date: date,
    time_start: timeStart,
    time_end: timeEnd,
    reason,
  });

  const push = await notifySupervisorOfContact(req.id);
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
    message: "ส่งคำขอเข้าพบไปยังหัวหน้าเรียบร้อย",
    requestId: req.id,
    notified: true,
  };
}

function isClockTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(value);
}
