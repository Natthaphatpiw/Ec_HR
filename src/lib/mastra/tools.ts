import {
  getEmployeeByCode,
  getEmployeeByLineId,
  getEmployeeName,
  getLeaveBalance,
  isDemoMode,
  listAttendanceForEmployee,
  listAttendanceLogs,
  listLeaveRequestsForOrg,
  listOvertimeRequestsForOrg,
  listPayrollsForEmployee,
} from "@/lib/data";
import type { Employee } from "@/lib/types";
import { agentToday, bangkokDate, bangkokTime, canViewPayroll, type AgentScope } from "./scope";

export interface AgentTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /** Every tool reads only what the caller's scope allows. */
  run: (input: Record<string, unknown>, scope: AgentScope) => Promise<unknown>;
}

const NOT_VISIBLE = { error: "Employee not found in your organization or team" };
// Canned demo content must never be presented as facts about a real tenant.
const NOT_AVAILABLE = { error: "This feature is not available yet" };
const MAX_ROWS = 50;

function limitFrom(input: Record<string, unknown>, fallback: number): number {
  const value = Number(input.limit);
  return Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), MAX_ROWS) : fallback;
}

/** An employee the caller is allowed to see, looked up by code or LINE id. */
async function findVisible(input: Record<string, unknown>, scope: AgentScope): Promise<Employee | undefined> {
  const code = typeof input.employee_code === "string" ? input.employee_code.trim() : "";
  const lineId = typeof input.line_user_id === "string" ? input.line_user_id.trim() : "";
  const found = code ? await getEmployeeByCode(code) : lineId ? await getEmployeeByLineId(lineId) : undefined;
  return found && scope.members.has(found.id) ? found : undefined;
}

export const TOOLS: AgentTool[] = [
  {
    name: "get_employee",
    description:
      "Look up an employee you are allowed to see by their employee_code (e.g. 'EMP001') or LINE user id. Returns name, role, department, position.",
    input_schema: {
      type: "object",
      properties: {
        employee_code: { type: "string", description: "Employee code like EMP001" },
        line_user_id: { type: "string", description: "LINE user ID starting with 'U'" },
      },
    },
    run: async (input, scope) => {
      const e = await findVisible(input, scope);
      if (!e) return NOT_VISIBLE;
      return {
        employee_code: e.employee_code,
        name: getEmployeeName(e, "en"),
        name_th: e.name_th,
        role: e.role,
        department: e.department,
        position: e.position,
        base_salary: canViewPayroll(scope, e.id) ? e.base_salary : undefined,
        line_bound: !!e.line_user_id,
      };
    },
  },
  {
    name: "list_attendance",
    description:
      "List recent attendance logs for one employee (by code) or for everyone you may see on a date. Times are Asia/Bangkok. Returns time, type (in/out), status.",
    input_schema: {
      type: "object",
      properties: {
        employee_code: { type: "string" },
        date: { type: "string", description: "ISO date YYYY-MM-DD; if omitted returns today" },
        limit: { type: "number", default: 10 },
      },
    },
    run: async (input, scope) => {
      const limit = limitFrom(input, 10);
      if (input.employee_code) {
        const emp = await findVisible(input, scope);
        if (!emp) return NOT_VISIBLE;
        const logs = (await listAttendanceForEmployee(emp.id)).slice(0, limit);
        return logs.map((l) => ({
          date: bangkokDate(new Date(l.timestamp)),
          time: bangkokTime(new Date(l.timestamp)),
          type: l.type,
          status: l.status,
        }));
      }
      const date = typeof input.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : agentToday();
      const logs = await listAttendanceLogs(scope.orgId);
      return logs
        .filter((l) => scope.members.has(l.employee_id) && bangkokDate(new Date(l.timestamp)) === date)
        .slice(0, limit)
        .map((l) => {
          const e = scope.members.get(l.employee_id);
          return {
            employee_code: e?.employee_code,
            name: e ? getEmployeeName(e, "en") : "?",
            time: bangkokTime(new Date(l.timestamp)),
            type: l.type,
            status: l.status,
          };
        });
    },
  },
  {
    name: "get_leave_balance",
    description: "Get the annual / sick / personal leave balance of an employee you may see",
    input_schema: {
      type: "object",
      properties: { employee_code: { type: "string" } },
      required: ["employee_code"],
    },
    run: async (input, scope) => {
      const emp = await findVisible(input, scope);
      if (!emp) return NOT_VISIBLE;
      const b = await getLeaveBalance(emp.id);
      return {
        employee_code: emp.employee_code,
        annual: { used: b.annual.used, remaining: b.annual.total - b.annual.used },
        sick: { used: b.sick.used, remaining: b.sick.total - b.sick.used },
        personal: { used: b.personal.used, remaining: b.personal.total - b.personal.used },
      };
    },
  },
  {
    name: "list_pending_approvals",
    description: "Return pending leave and overtime requests of the people you may see",
    input_schema: { type: "object", properties: {} },
    run: async (_input, scope) => {
      const [leaves, ots] = await Promise.all([
        listLeaveRequestsForOrg(scope.orgId),
        listOvertimeRequestsForOrg(scope.orgId),
      ]);
      const code = (employeeId: string) => scope.members.get(employeeId)?.employee_code;
      return {
        leaves: leaves
          .filter((l) => l.status === "pending" && scope.members.has(l.employee_id))
          .slice(0, MAX_ROWS)
          .map((l) => ({
            employee: code(l.employee_id),
            type: l.leave_type,
            from: l.start_date,
            to: l.end_date,
            days: l.days,
            reason: l.reason,
          })),
        overtime: ots
          .filter((o) => o.status === "pending" && scope.members.has(o.employee_id))
          .slice(0, MAX_ROWS)
          .map((o) => ({
            employee: code(o.employee_id),
            date: o.date,
            hours: o.hours,
            reason: o.reason,
          })),
      };
    },
  },
  {
    name: "get_payroll_summary",
    description:
      "Get the payroll summary (latest 6 months or one month) of yourself, or of anyone in the organization if you are HR, an executive or the owner",
    input_schema: {
      type: "object",
      properties: {
        employee_code: { type: "string" },
        month_year: { type: "string", description: "Format YYYY-MM" },
      },
    },
    run: async (input, scope) => {
      if (!input.employee_code) return { error: "employee_code required" };
      const emp = await findVisible(input, scope);
      if (!emp) return NOT_VISIBLE;
      if (!canViewPayroll(scope, emp.id)) return { error: "Payroll of this employee is not available to you" };
      const payrolls = await listPayrollsForEmployee(emp.id);
      const filtered = input.month_year
        ? payrolls.filter((p) => p.month_year === input.month_year)
        : payrolls.slice(0, 6);
      return filtered.map((p) => ({
        month: p.month_year,
        base_pay: p.base_pay,
        ot_pay: p.ot_pay,
        ssf: p.ssf_deduction,
        tax: p.tax_deduction,
        net_pay: p.net_pay,
      }));
    },
  },
  {
    name: "suggest_shift_schedule",
    description:
      "Suggest a shift schedule for the upcoming week. Returns a list of recommendations the manager can apply.",
    input_schema: {
      type: "object",
      properties: {
        department: { type: "string" },
        days: { type: "number", default: 7 },
      },
    },
    run: async (input, scope) => {
      if (!isDemoMode()) return NOT_AVAILABLE;
      const dept = typeof input.department === "string" && input.department ? input.department : "Production";
      const team = Array.from(scope.members.values()).filter((e) => e.department === dept);
      return {
        department: dept,
        suggestions: [
          `Add 2 evening-shift slots Friday for ${team[0]?.employee_code} and ${team[1]?.employee_code} (lowest OT this month)`,
          "Rotate Group B off Saturday — they've worked 6 consecutive days",
          "Pre-approve OT for May 14 to cover overlapping leave requests",
        ],
      };
    },
  },
  {
    name: "predict_absenteeism",
    description: "Predict absenteeism risk for tomorrow based on history",
    input_schema: {
      type: "object",
      properties: { date: { type: "string", description: "ISO date YYYY-MM-DD" } },
    },
    run: async (_input, scope) => {
      if (!isDemoMode()) return NOT_AVAILABLE;
      const visibleCodes = new Set(Array.from(scope.members.values()).map((e) => e.employee_code));
      return {
        date: "2026-05-10",
        risk: "moderate",
        flagged_employees: [
          { code: "EMP010", reason: "Late 3 times this week" },
          { code: "EMP007", reason: "Unbound LINE account, no clock-in last 2 days" },
        ].filter((flag) => visibleCodes.has(flag.code)),
        suggested_action: "Send a check-in nudge via LINE OA at 06:30",
      };
    },
  },
  {
    name: "draft_announcement",
    description:
      "Draft a LINE announcement message in the requested language. Returns a string ready to broadcast.",
    input_schema: {
      type: "object",
      properties: {
        topic: { type: "string" },
        language: { type: "string", enum: ["en", "th", "zh"], default: "th" },
      },
      required: ["topic"],
    },
    run: async (input) => {
      const topic = String(input.topic ?? "").slice(0, 200);
      const lang = (input.language as string) ?? "th";
      const templates: Record<string, string> = {
        en: `Hi team, ${topic}. Please confirm by replying YES in this chat. — HR`,
        th: `เรียนทีมงาน เรื่อง ${topic} กรุณาตอบกลับ YES ในแชทนี้เพื่อยืนยัน — ฝ่ายบุคคล`,
        zh: `各位同事,关于${topic},请在此聊天中回复 YES 确认。— 人力资源部`,
      };
      return { language: lang, message: templates[lang] ?? templates.en };
    },
  },
];

export function getToolByName(name: string): AgentTool | undefined {
  return TOOLS.find((t) => t.name === name);
}
