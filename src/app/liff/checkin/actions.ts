"use server";

import { getLastAttendanceLog, recordAttendance } from "@/lib/data";
import { requireLiffActor } from "@/lib/liff-actor";
import type { AttendanceLog, AttendanceType } from "@/lib/types";
import { haversineMeters } from "@/lib/utils";

export interface CheckinStatus {
  employeeId: string | null;
  lastLog: PublicAttendance | null;
  /** True when the last log was an "in" — UI should prompt for "out" next */
  hasOpenSession: boolean;
}

interface PublicAttendance {
  id: string;
  type: AttendanceType;
  timestamp: string;
  latitude: number | null;
  longitude: number | null;
}

const EMPTY_STATUS: CheckinStatus = { employeeId: null, lastLog: null, hasOpenSession: false };
const MAX_REASON_LENGTH = 500;

function publicLog(log: AttendanceLog | undefined): PublicAttendance | null {
  if (!log) return null;
  return {
    id: log.id,
    type: log.type,
    timestamp: log.timestamp,
    latitude: log.latitude,
    longitude: log.longitude,
  };
}

async function statusFor(employeeId: string): Promise<CheckinStatus> {
  const last = await getLastAttendanceLog(employeeId);
  return {
    employeeId,
    lastLog: publicLog(last),
    hasOpenSession: last?.type === "in",
  };
}

/** Check-in status of the signed-in employee. */
export async function loadCheckinStatus(): Promise<CheckinStatus> {
  const actor = await requireLiffActor();
  if (!actor.ok) return EMPTY_STATUS;
  return statusFor(actor.employee.id);
}

export interface CheckinResult {
  ok: boolean;
  message: string;
  status?: CheckinStatus;
}

export async function clockAction(input: {
  type: AttendanceType;
  latitude?: number;
  longitude?: number;
  reason?: string;
}): Promise<CheckinResult> {
  const actor = await requireLiffActor();
  if (!actor.ok) return { ok: false, message: actor.message };
  const { employee, organization } = actor;

  if (input?.type !== "in" && input?.type !== "out") {
    return { ok: false, message: "ประเภทการลงเวลาไม่ถูกต้อง" };
  }
  const latitude = coordinate(input.latitude, 90);
  const longitude = coordinate(input.longitude, 180);
  const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, MAX_REASON_LENGTH) : "";

  if (organization.geofence_enabled) {
    const centerLat = finiteNumber(organization.geofence_lat);
    const centerLng = finiteNumber(organization.geofence_lng);
    const radiusM = finiteNumber(organization.geofence_radius);
    if (centerLat === null || centerLng === null || radiusM === null || radiusM <= 0) {
      return {
        ok: false,
        message: "องค์กรเปิดตรวจระยะ แต่ยังตั้งค่าจุดทำงานไม่ครบ กรุณาติดต่อหัวหน้าหรือ HR",
      };
    }

    if (latitude === null || longitude === null) {
      return {
        ok: false,
        message: "บริษัทเปิดใช้ geofence กรุณาอนุญาต GPS ก่อนกดเข้าและออกงาน",
      };
    }

    const distanceM = haversineMeters(latitude, longitude, centerLat, centerLng);
    if (distanceM > radiusM) {
      return {
        ok: false,
        message: `คุณอยู่ห่างจุดทำงาน ${Math.round(distanceM).toLocaleString("th-TH")} เมตร เกินรัศมีที่อนุญาต ${Math.round(radiusM).toLocaleString("th-TH")} เมตร`,
      };
    }
  }

  const res = await recordAttendance({
    employee_id: employee.id,
    type: input.type,
    latitude,
    longitude,
    reason: reason || null,
  });
  if (!res.ok) {
    return { ok: false, message: res.message };
  }
  return { ok: true, message: res.message, status: await statusFor(employee.id) };
}

function finiteNumber(value: number | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function coordinate(value: unknown, limit: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.abs(value) <= limit ? value : null;
}
