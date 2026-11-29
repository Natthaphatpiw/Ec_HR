"use server";

import { isDemoMode } from "@/lib/data";
import { EMPLOYEES } from "@/lib/demo-data";
import { getRegistrationIdentity } from "@/lib/registration-session";

export interface BindResult {
  ok: boolean;
  message: string;
  employeeName?: string;
  department?: string;
  position?: string;
}

export async function bindLineAccount(formData: FormData): Promise<BindResult> {
  // Binding only edits the in-memory demo roster. Outside demo mode it must
  // not report success: employees join a company through its invite link.
  if (!isDemoMode()) {
    return { ok: false, message: "หน้านี้ใช้ได้เฉพาะโหมดสาธิต กรุณาเข้าร่วมบริษัทผ่านลิงก์คำเชิญจากหัวหน้า" };
  }
  // The LINE id must be the one in the verified session, not just any id the
  // browser sends.
  const identity = await getRegistrationIdentity(formData.get("lineUserId"));
  if (!identity.ok) return { ok: false, message: identity.message };
  const lineUserId = identity.lineUserId;
  const employeeCode = String(formData.get("employeeCode") ?? "").toUpperCase().trim();

  if (!employeeCode) {
    return { ok: false, message: "Employee code is required." };
  }

  const employee = EMPLOYEES.find((e) => e.employee_code === employeeCode);
  if (!employee) {
    return { ok: false, message: "Employee code not found. Please contact HR." };
  }
  if (employee.line_user_id && employee.line_user_id !== lineUserId) {
    return { ok: false, message: "This employee code is already linked to another LINE account." };
  }
  const alreadyBound = EMPLOYEES.find(
    (e) => e.line_user_id === lineUserId && e.employee_code !== employeeCode,
  );
  if (alreadyBound) {
    return {
      ok: false,
      message: `This LINE account is already linked to ${alreadyBound.employee_code}.`,
    };
  }

  // In production: UPDATE employees SET line_user_id = $1 WHERE employee_code = $2
  // For demo: mutate in-memory
  employee.line_user_id = lineUserId;

  return {
    ok: true,
    message: "Account bound successfully. Welcome to EC AIHR.",
    employeeName: employee.name_en ?? employee.employee_code ?? "",
    department: employee.department ?? "",
    position: employee.position ?? "",
  };
}
