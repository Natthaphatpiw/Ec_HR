"use server";

import {
  createSupervisorAssignment,
  deleteScheduleEntry as deleteEntry,
  getEmployeeById,
  listPendingScheduleChanges,
  markScheduleChangeNotified,
  upsertScheduleEntry,
} from "@/lib/data";
import { activeTeamOf, isRecordId, requireLiffActor } from "@/lib/liff-actor";
import { pushFlex } from "@/lib/line/client";
import { buildScheduleChangeCard } from "@/lib/line/flex";
import type { ScheduleEntryType } from "@/lib/types";

const ENTRY_TYPES: readonly ScheduleEntryType[] = ["work", "overtime", "leave"];
const MAX_NOTES_LENGTH = 500;
const MAX_ASSIGNEES = 200;

export interface ScheduleSaveResult {
  ok: boolean;
  message?: string;
}

function invalidEntry(date: unknown, entryType: unknown): string | null {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + "T00:00:00Z"))) {
    return "วันที่ไม่ถูกต้อง";
  }
  if (!ENTRY_TYPES.includes(entryType as ScheduleEntryType)) return "ประเภทตารางงานไม่ถูกต้อง";
  return null;
}

function invalidHours(hours: unknown): string | null {
  return typeof hours === "number" && Number.isFinite(hours) && hours >= 0 && hours <= 24
    ? null
    : "ชั่วโมงต้องอยู่ระหว่าง 0–24";
}

function cleanNotes(notes: unknown): string | null {
  return typeof notes === "string" && notes.trim() ? notes.trim().slice(0, MAX_NOTES_LENGTH) : null;
}

/** The signed-in employee edits their own schedule. Supervisor locks still win. */
export async function saveScheduleEntry(input: {
  date: string;
  entryType: ScheduleEntryType;
  hours: number;
  notes?: string | null;
}): Promise<ScheduleSaveResult> {
  const actor = await requireLiffActor();
  if (!actor.ok) return { ok: false, message: actor.message };
  const problem = invalidEntry(input?.date, input?.entryType) ?? invalidHours(input?.hours);
  if (problem) return { ok: false, message: problem };

  await upsertScheduleEntry({
    employee_id: actor.employee.id,
    date: input.date,
    entry_type: input.entryType,
    hours: input.hours,
    notes: cleanNotes(input.notes),
    created_by_id: actor.employee.id,
    is_supervisor_override: false,
  });
  return { ok: true };
}

/** The signed-in employee removes one of their own entries. */
export async function removeScheduleEntry(input: {
  date: string;
  entryType: ScheduleEntryType;
}): Promise<ScheduleSaveResult> {
  const actor = await requireLiffActor();
  if (!actor.ok) return { ok: false, message: actor.message };
  const problem = invalidEntry(input?.date, input?.entryType);
  if (problem) return { ok: false, message: problem };

  await deleteEntry(actor.employee.id, input.date, input.entryType, actor.employee.id);
  return { ok: true };
}

/** A supervisor assigns hours to members of their own active team. */
export async function saveSupervisorAssignment(input: {
  date: string;
  entryType: ScheduleEntryType;
  hours: number;
  notes?: string | null;
  employeeIds: string[];
}): Promise<ScheduleSaveResult> {
  const actor = await requireLiffActor();
  if (!actor.ok) return { ok: false, message: actor.message };
  const supervisor = actor.employee;
  if (!supervisor.is_supervisor) return { ok: false, message: "เฉพาะหัวหน้างานเท่านั้น" };

  const problem = invalidEntry(input?.date, input?.entryType) ?? invalidHours(input?.hours);
  if (problem) return { ok: false, message: problem };
  const requested = Array.isArray(input.employeeIds)
    ? Array.from(new Set(input.employeeIds.filter(isRecordId)))
    : [];
  if (requested.length === 0) {
    return { ok: false, message: "กรุณาเลือกพนักงานอย่างน้อย 1 คน" };
  }
  if (requested.length > MAX_ASSIGNEES) {
    return { ok: false, message: `เลือกพนักงานได้ครั้งละไม่เกิน ${MAX_ASSIGNEES} คน` };
  }
  const team = new Set((await activeTeamOf(supervisor)).map((member) => member.id));
  if (requested.some((id) => !team.has(id))) {
    return { ok: false, message: "มีพนักงานที่ไม่ได้อยู่ในทีมของคุณ กรุณาโหลดหน้าใหม่แล้วลองอีกครั้ง" };
  }

  await createSupervisorAssignment({
    supervisor_id: supervisor.id,
    date: input.date,
    entry_type: input.entryType,
    hours: input.hours,
    notes: cleanNotes(input.notes),
    employee_ids: requested,
  });
  await flushPendingScheduleNotifications(requested);
  return { ok: true, message: `อัพเดทตารางให้พนักงาน ${requested.length} คน` };
}

// =========================================================================
// Drain the schedule_changes queue → push LINE Flex card to each employee.
// Only the changes of the employees this mutation touched are sent, so one
// organization's failed pushes are never retried on another one's request.
// In production this would be a cron, but for demo we run it inline after
// every supervisor mutation so the LINE side stays in sync immediately.
// =========================================================================

function scheduleActionUrl(): string {
  const liffId = process.env.NEXT_PUBLIC_LIFF_ID_ATTENDANCE;
  if (liffId) return `https://liff.line.me/${liffId}/schedule`;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://ec-hr-one.vercel.app";
  return `${appUrl.replace(/\/$/, "")}/liff/my-attendance/schedule`;
}

async function flushPendingScheduleNotifications(employeeIds: string[]) {
  const pending = await listPendingScheduleChanges(employeeIds);
  console.log("[schedule notify] pending count:", pending.length);
  if (pending.length === 0) return;

  const actionUrl = scheduleActionUrl();
  for (const c of pending) {
    const emp = await getEmployeeById(c.employee_id);
    const changedBy = c.changed_by_id ? await getEmployeeById(c.changed_by_id) : null;

    if (!emp?.line_user_id) {
      console.warn("[schedule notify] skipping (no line_user_id)", {
        change_id: c.id,
        employee_id: c.employee_id,
      });
      await markScheduleChangeNotified(c.id);
      continue;
    }

    const card = buildScheduleChangeCard({
      date: c.date,
      entryType: c.entry_type,
      previousHours: c.previous_hours,
      newHours: c.new_hours,
      changedByName:
        changedBy?.name_th ?? changedBy?.name_en ?? changedBy?.employee_code ?? "Supervisor",
      actionUrl,
    });

    const res = await pushFlex(emp.line_user_id, card);
    if (!res.ok) {
      console.error("[schedule notify] pushFlex failed", {
        change_id: c.id,
        employee_id: emp.id,
        detail: res.message ?? `HTTP ${res.status ?? "?"}`,
      });
      // Keep the row unmarked so the next change for this employee can retry.
      continue;
    }
    console.log("[schedule notify] sent", {
      change_id: c.id,
      date: c.date,
      entry_type: c.entry_type,
    });
    await markScheduleChangeNotified(c.id);
  }
}
