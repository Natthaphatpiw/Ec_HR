import "server-only";

import type { DashboardAccess } from "@/lib/dashboard-access";
import {
  isDemoMode,
  listAttendanceLogs,
  listEmployeesForOrg,
  listEmployeeShifts,
  listLeaveRequestsForOrg,
  listOvertimeRequestsForOrg,
  listScheduleEntries,
  listShifts,
} from "@/lib/data";
import {
  loadDemoWorkforceDataset,
  shouldUseDemoWorkforceSource,
} from "@/lib/demo-workforce";
import type { AttendanceLog, Employee } from "@/lib/types";
import { currentBangkokDate } from "@/lib/workforce-assistant/dates";

function visibleEmployees(access: DashboardAccess, employees: Employee[]): Employee[] {
  const allowed = access.scope === "team" ? new Set(access.employeeIds ?? []) : null;
  return employees.filter(
    (employee) => employee.org_id === access.orgId && (!allowed || allowed.has(employee.id)),
  );
}

export async function getDashboardEmployees(access: DashboardAccess): Promise<Employee[]> {
  return visibleEmployees(access, await listEmployeesForOrg(access.orgId));
}

export function dashboardReferenceDate(access: DashboardAccess): string {
  if (shouldUseDemoWorkforceSource(access.orgId)) return loadDemoWorkforceDataset().period.endDate;
  // Keep the seeded attendance and KPI frame intact when using in-memory data.
  return isDemoMode() ? "2026-05-09" : currentBangkokDate();
}

export function dashboardLogDate(access: DashboardAccess, timestamp: string): string {
  if (isDemoMode()) return timestamp.slice(0, 10);
  return currentBangkokDate(new Date(timestamp));
}

export function shiftDashboardDate(date: string, offset: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}

export function validDashboardDate(raw: string | string[] | undefined, fallback: string): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return fallback;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
    ? value
    : fallback;
}

export async function getDashboardMonitoringData(access: DashboardAccess) {
  const [employees, attendance, leaveRequests, overtimeRequests] = await Promise.all([
    getDashboardEmployees(access),
    listAttendanceLogs(access.orgId),
    listLeaveRequestsForOrg(access.orgId),
    listOvertimeRequestsForOrg(access.orgId),
  ]);
  const allowed = new Set(employees.map((employee) => employee.id));
  const logs = attendance.filter((log) => allowed.has(log.employee_id));
  const leaves = leaveRequests.filter((request) => allowed.has(request.employee_id));
  const overtime = overtimeRequests.filter((request) => allowed.has(request.employee_id));
  const referenceDate = dashboardReferenceDate(access);
  const active = employees.filter((employee) => employee.account_status === "active");
  const eligible = active.filter((employee) => employee.role !== "executive");
  const eligibleIds = new Set(eligible.map((employee) => employee.id));
  const clockIns = (date: string): AttendanceLog[] =>
    logs.filter(
      (log) => log.type === "in" && dashboardLogDate(access, log.timestamp) === date && eligibleIds.has(log.employee_id),
    );
  const todayLogs = clockIns(referenceDate);
  const presentIds = new Set(todayLogs.map((log) => log.employee_id));
  const leaveIds = new Set(
    leaves
      .filter(
        (request) => request.status === "approved" && request.start_date <= referenceDate && request.end_date >= referenceDate && eligibleIds.has(request.employee_id),
      )
      .map((request) => request.employee_id),
  );
  const stats = {
    totalEmployees: active.length,
    presentToday: presentIds.size,
    onLeaveToday: leaveIds.size,
    pendingApprovals: leaves.filter((request) => request.status === "pending").length + overtime.filter((request) => request.status === "pending").length,
    attendanceRate: eligible.length ? Math.round((presentIds.size / eligible.length) * 100) : 0,
    lateToday: new Set(todayLogs.filter((log) => log.status === "late").map((log) => log.employee_id)).size,
  };
  const trend = Array.from({ length: 7 }, (_, index) => {
    const date = shiftDashboardDate(referenceDate, index - 6);
    const entries = clockIns(date);
    const present = new Set(entries.map((log) => log.employee_id)).size;
    return {
      date,
      present,
      late: new Set(entries.filter((log) => log.status === "late").map((log) => log.employee_id)).size,
      absent: Math.max(0, eligible.length - present),
    };
  });
  const departments = new Map<string, number>();
  for (const employee of active) {
    const name = employee.department || "Unassigned";
    departments.set(name, (departments.get(name) ?? 0) + 1);
  }
  const breakdown = Array.from(departments, ([department, count]) => ({ department, count }));
  return { employees, logs, leaves, overtime, stats, trend, breakdown, referenceDate };
}

export async function getDashboardSchedule(
  access: DashboardAccess,
  weekStart: string,
  weekEnd: string,
) {
  const [employees, shifts, assignments] = await Promise.all([
    getDashboardEmployees(access),
    listShifts(access.orgId),
    listEmployeeShifts(access.orgId),
  ]);
  const allowed = new Set(employees.map((employee) => employee.id));
  const scheduleEntries = (
    await Promise.all(employees.map((employee) => listScheduleEntries(employee.id, weekStart, weekEnd)))
  ).flat();
  return {
    employees,
    shifts,
    employeeShifts: assignments.filter(
      (assignment) => allowed.has(assignment.employee_id) && assignment.date >= weekStart && assignment.date <= weekEnd,
    ),
    scheduleEntries: scheduleEntries.filter((entry) => allowed.has(entry.employee_id)),
  };
}
