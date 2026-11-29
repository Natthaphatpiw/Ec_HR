/**
 * Which employee profile fields each kind of editor may change.
 *
 * Shared by the server (which enforces it) and the LIFF profile form (which
 * only shows what the editor may change). Pay and bank details belong to HR
 * and the organization owner; job placement also to the direct supervisor;
 * everyone keeps their own contact details and bank account current.
 */
export type ProfileEditorRole = "self" | "supervisor" | "hr";

export type ProfileFieldKey =
  | "name_th"
  | "name_en"
  | "name_zh"
  | "nickname"
  | "phone"
  | "address"
  | "emergency_contact"
  | "date_of_birth"
  | "gender"
  | "marital_status"
  | "home_lat"
  | "home_lng"
  | "home_location_label"
  | "home_location_source"
  | "profile_photo_url"
  | "department"
  | "position"
  | "job_title"
  | "shift_group"
  | "employment_type"
  | "hire_date"
  | "bank_account"
  | "base_salary"
  | "notes";

const PERSONAL: ProfileFieldKey[] = [
  "name_th",
  "name_en",
  "name_zh",
  "nickname",
  "phone",
  "address",
  "emergency_contact",
  "date_of_birth",
  "gender",
  "marital_status",
  "home_lat",
  "home_lng",
  "home_location_label",
  "home_location_source",
  "profile_photo_url",
];

const JOB: ProfileFieldKey[] = [
  "department",
  "position",
  "job_title",
  "shift_group",
  "employment_type",
  "hire_date",
];

const EDITABLE: Record<ProfileEditorRole, ReadonlySet<ProfileFieldKey>> = {
  self: new Set([...PERSONAL, "bank_account"]),
  supervisor: new Set([...PERSONAL, ...JOB]),
  hr: new Set([...PERSONAL, ...JOB, "bank_account", "base_salary", "notes"]),
};

export const PROFILE_FIELD_LABELS: Record<ProfileFieldKey, string> = {
  name_th: "ชื่อภาษาไทย",
  name_en: "ชื่อภาษาอังกฤษ",
  name_zh: "ชื่อภาษาจีน",
  nickname: "ชื่อเล่น",
  phone: "เบอร์โทร",
  address: "ที่อยู่",
  emergency_contact: "ผู้ติดต่อฉุกเฉิน",
  date_of_birth: "วันเกิด",
  gender: "เพศ",
  marital_status: "สถานภาพ",
  home_lat: "ละติจูด",
  home_lng: "ลองจิจูด",
  home_location_label: "ป้ายกำกับพิกัด",
  home_location_source: "ที่มาของพิกัด",
  profile_photo_url: "รูปโปรไฟล์",
  department: "แผนก",
  position: "ตำแหน่ง",
  job_title: "ตำแหน่งเสริม",
  shift_group: "กะ",
  employment_type: "ประเภทการจ้าง",
  hire_date: "วันเริ่มงาน",
  bank_account: "บัญชีธนาคาร",
  base_salary: "เงินเดือน",
  notes: "หมายเหตุ",
};

export function canEditProfileField(role: ProfileEditorRole, field: ProfileFieldKey): boolean {
  return EDITABLE[role].has(field);
}

/** Pay and identity numbers stay hidden from supervisors viewing a team member. */
export function canSeeSensitiveProfile(role: ProfileEditorRole): boolean {
  return role !== "supervisor";
}
