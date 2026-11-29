"use server";

import {
  getEmployeeById,
  getProfileEditPermission,
  updateEmployeeProfile,
  type ProfileEditableFields,
} from "@/lib/data";
import { activeTeamOf, isRecordId, requireLiffActor } from "@/lib/liff-actor";
import { canSeeSensitiveProfile, type ProfileEditorRole } from "@/lib/profile-policy";
import type { Employee, HomeLocationSource } from "@/lib/types";

export interface ProfileBundle {
  me: PublicEmployee;
  team: PublicEmployee[];
}

export interface PublicEmployee {
  id: string;
  name_th: string | null;
  name_en: string | null;
  nickname: string | null;
  role: Employee["role"];
  account_status: Employee["account_status"];
  department: string | null;
  position: string | null;
  job_title: string | null;
  shift_group: string | null;
  phone: string | null;
  date_of_birth: string | null;
  national_id: string | null;
  address: string | null;
  emergency_contact: string | null;
  bank_account: string | null;
  base_salary: number | null;
  hire_date: string | null;
  employment_type: Employee["employment_type"];
  gender: Employee["gender"];
  marital_status: Employee["marital_status"];
  home_lat: number | null;
  home_lng: number | null;
  home_location_label: string | null;
  home_location_source: Employee["home_location_source"];
  profile_photo_url: string | null;
  is_supervisor: boolean;
  org_id: string;
  employee_code: string | null;
}

/** Supervisors never receive a team member's ID card, bank, or pay numbers. */
function publicEmployee(e: Employee, viewer: ProfileEditorRole = "self"): PublicEmployee {
  const sensitive = canSeeSensitiveProfile(viewer);
  return {
    id: e.id,
    name_th: e.name_th,
    name_en: e.name_en,
    nickname: e.nickname,
    role: e.role,
    account_status: e.account_status,
    department: e.department,
    position: e.position,
    job_title: e.job_title,
    shift_group: e.shift_group,
    phone: e.phone,
    date_of_birth: e.date_of_birth,
    national_id: sensitive ? e.national_id : null,
    address: e.address,
    emergency_contact: e.emergency_contact,
    bank_account: sensitive ? e.bank_account : null,
    base_salary: sensitive ? e.base_salary : null,
    hire_date: e.hire_date,
    employment_type: e.employment_type,
    gender: e.gender,
    marital_status: e.marital_status,
    home_lat: e.home_lat,
    home_lng: e.home_lng,
    home_location_label: e.home_location_label,
    home_location_source: e.home_location_source,
    profile_photo_url: e.profile_photo_url,
    is_supervisor: e.is_supervisor,
    org_id: e.org_id,
    employee_code: e.employee_code,
  };
}

/** Profile of the signed-in employee and, for supervisors, their team. */
export async function loadProfileBundle(): Promise<ProfileBundle | null> {
  const actor = await requireLiffActor();
  if (!actor.ok) return null;
  const me = actor.employee;
  const team = me.is_supervisor ? await activeTeamOf(me) : [];
  return {
    me: publicEmployee(me),
    team: team.map((member) => publicEmployee(member, "supervisor")),
  };
}

export async function loadEmployeeForEdit(
  targetId: string,
): Promise<{ ok: true; target: PublicEmployee; permission: ProfileEditorRole } | { ok: false; reason: string }> {
  const actor = await requireLiffActor();
  if (!actor.ok) return { ok: false, reason: actor.message };
  if (!isRecordId(targetId)) return { ok: false, reason: "not found" };
  const perm = await getProfileEditPermission(actor.employee.id, targetId);
  if (perm === "denied") return { ok: false, reason: "no permission" };
  const target = await getEmployeeById(targetId);
  if (!target) return { ok: false, reason: "not found" };
  return { ok: true, target: publicEmployee(target, perm), permission: perm };
}

export interface ProfilePatchResult {
  ok: boolean;
  message: string;
  employee?: PublicEmployee;
}

function optionalString(value: FormDataEntryValue | null): string | undefined {
  if (value == null) return undefined;
  const v = String(value).trim();
  return v ? v : undefined;
}

function optionalNumber(value: FormDataEntryValue | null): number | null | undefined {
  if (value == null) return undefined;
  const raw = String(value).trim();
  if (raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function parseHomeSource(raw: string | undefined): HomeLocationSource | undefined {
  if (!raw) return undefined;
  const allowed: HomeLocationSource[] = ["gps", "maps_url", "manual"];
  return (allowed as string[]).includes(raw) ? (raw as HomeLocationSource) : undefined;
}

export async function submitProfilePatch(
  targetId: string,
  formData: FormData,
): Promise<ProfilePatchResult> {
  const signedIn = await requireLiffActor();
  if (!signedIn.ok) return { ok: false, message: signedIn.message };
  const actor = signedIn.employee;
  if (!isRecordId(targetId) || !(formData instanceof FormData)) {
    return { ok: false, message: "ข้อมูลไม่ถูกต้อง" };
  }

  const patch: ProfileEditableFields = {
    name_th: optionalString(formData.get("nameTh")),
    name_en: optionalString(formData.get("nameEn")),
    nickname: optionalString(formData.get("nickname")),
    phone: optionalString(formData.get("phone")),
    address: optionalString(formData.get("address")),
    emergency_contact: optionalString(formData.get("emergencyContact")),
    bank_account: optionalString(formData.get("bankAccount")),
    department: optionalString(formData.get("department")),
    position: optionalString(formData.get("position")),
    job_title: optionalString(formData.get("jobTitle")),
    shift_group: optionalString(formData.get("shiftGroup")),
    base_salary: optionalNumber(formData.get("baseSalary")),
    home_lat: optionalNumber(formData.get("homeLat")),
    home_lng: optionalNumber(formData.get("homeLng")),
    home_location_label: optionalString(formData.get("homeLocationLabel")),
    home_location_source: parseHomeSource(optionalString(formData.get("homeLocationSource"))),
  };
  const reason = optionalString(formData.get("reason"));

  const res = await updateEmployeeProfile(actor.id, targetId, patch, reason);
  if (!res.ok || !res.employee) {
    return { ok: false, message: res.message };
  }
  const viewer = await getProfileEditPermission(actor.id, targetId);
  return {
    ok: true,
    message: res.message,
    employee: publicEmployee(res.employee, viewer === "denied" ? "supervisor" : viewer),
  };
}
