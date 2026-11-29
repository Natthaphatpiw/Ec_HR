"use server";

import { revalidatePath } from "next/cache";
import {
  updateOrganizationGeofence,
} from "@/lib/data";
import { getDashboardAccess } from "@/lib/dashboard-access";

export interface GeofenceSettingsResult {
  ok: boolean;
  message: string;
}

function parseRequiredNumber(
  formData: FormData,
  field: string,
  label: string,
): number {
  const raw = String(formData.get(field) ?? "").trim();
  if (!raw) throw new Error(`กรุณาระบุ${label}`);
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${label}ไม่ถูกต้อง`);
  return value;
}

async function resolveAuthorizedOrganizationId(): Promise<string> {
  const access = await getDashboardAccess();
  if (!access) throw new Error("กรุณาเข้าสู่ระบบ Dashboard ก่อนแก้ไขการตั้งค่า");
  if (access.scope !== "organization" || !access.canManageOrganization || access.readOnlyDemo) {
    throw new Error("เฉพาะเจ้าขององค์กรหรือ HR ที่มีสิทธิ์จัดการองค์กรเท่านั้นที่แก้ไข geofence ได้");
  }
  return access.orgId;
}

export async function saveGeofenceSettings(
  formData: FormData,
): Promise<GeofenceSettingsResult> {
  try {
    const orgId = await resolveAuthorizedOrganizationId();
    const latitude = parseRequiredNumber(formData, "latitude", "ละติจูด");
    const longitude = parseRequiredNumber(formData, "longitude", "ลองจิจูด");
    const radiusM = parseRequiredNumber(formData, "radiusM", "รัศมี");

    if (latitude < -90 || latitude > 90) {
      return { ok: false, message: "ละติจูดต้องอยู่ระหว่าง -90 ถึง 90" };
    }
    if (longitude < -180 || longitude > 180) {
      return { ok: false, message: "ลองจิจูดต้องอยู่ระหว่าง -180 ถึง 180" };
    }
    if (radiusM < 10 || radiusM > 10_000) {
      return { ok: false, message: "รัศมีต้องอยู่ระหว่าง 10 ถึง 10,000 เมตร" };
    }

    const enabledValue = String(formData.get("enabled") ?? "false");
    const enabled = enabledValue === "true" || enabledValue === "on" || enabledValue === "1";

    await updateOrganizationGeofence(orgId, {
      enabled,
      latitude,
      longitude,
      radiusM,
    });

    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/attendance");
    revalidatePath("/liff/checkin");

    return {
      ok: true,
      message: enabled
        ? `เปิดใช้ geofence รัศมี ${Math.round(radiusM).toLocaleString("th-TH")} เมตรแล้ว`
        : "ปิดการบังคับตรวจระยะแล้ว ระบบจะยังบันทึกพิกัดเพื่อใช้ตรวจสอบย้อนหลัง",
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "บันทึกการตั้งค่าไม่สำเร็จ",
    };
  }
}
