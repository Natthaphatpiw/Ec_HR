import "server-only";
import { DataType, newDb } from "pg-mem";
import { runInNewContext } from "node:vm";
import { AIDataRpcError, callAIDataRpc, isDemoMode, listAttendanceLogs, listLeaveRequestsForOrg, listOvertimeRequestsForOrg, listContactRequestsForOrg, listScheduleEntries, listPayrolls } from "@/lib/data";
import { buildDemoWorkforceAnalytics, loadDemoWorkforceDataset, shouldUseDemoWorkforceSource } from "@/lib/demo-workforce";
import type { AgentIdentity } from "./identity";
import { resolveAgentDataScope } from "./scope";
import { SQL_BYTE_LIMIT, SQL_ROW_LIMIT, SQL_SOURCES, SqlPolicyError, validateScopedSql, type SqlSourceName } from "./sql-policy";

export interface ScopedSqlResult {
  ok: boolean;
  rows: Record<string, unknown>[];
  columns?: string[];
  rowCount: number;
  truncated: boolean;
  source: "supabase" | "demo";
  error?: { code: string; message: string };
}

export function getScopedSqlCatalog(identity: AgentIdentity) {
  return {
    dialect: "PostgreSQL SELECT",
    sources: Object.entries(SQL_SOURCES).filter(([name]) => name !== "hr_payroll" || (identity.canViewPayroll && identity.scope === "organization")).map(([name, columns]) => ({ name, columns })),
    functions: ["count", "sum", "avg", "min", "max", "round", "coalesce", "nullif", "abs", "lower", "upper", "date_trunc"],
    rules: ["Single SELECT, no CTE or subqueries; at most three joined sources.", "JOIN on employee_id, with ON or USING. No CROSS JOIN.", "Only catalog columns. No identifiers, GPS, bank details, or private photos.", "Rows already restricted to your current organization and authorized employees.", "Payroll is available only for authorized organization administrators.", "Attendance date uses organization timezone; timestamp is a UTC instant.", "At most 200 rows and 64 KiB. Use aggregates for complete counts.", "Unknown columns and invalid SELECTs can be corrected and retried."],
  };
}

function failure(source: ScopedSqlResult["source"], code: string, message: string): ScopedSqlResult {
  return { ok: false, rows: [], rowCount: 0, truncated: false, source, error: { code, message: message.slice(0, 240) } };
}

function boundedResult(rows: Record<string, unknown>[], source: ScopedSqlResult["source"]): ScopedSqlResult {
  const selected: Record<string, unknown>[] = [];
  let bytes = 2;
  for (const row of rows.slice(0, SQL_ROW_LIMIT)) {
    const size = Buffer.byteLength(JSON.stringify(row), "utf8") + 1;
    if (bytes + size > SQL_BYTE_LIMIT - 2_048) break;
    bytes += size;
    selected.push(row);
  }
  return { ok: true, rows: selected, columns: Object.keys(selected[0] ?? {}), rowCount: selected.length, truncated: selected.length < rows.length, source };
}

async function executeDemo(identity: AgentIdentity, sql: string, sources: SqlSourceName[], signal?: AbortSignal): Promise<ScopedSqlResult> {
  const scope = await resolveAgentDataScope(identity);
  if (signal?.aborted) return failure("demo", "aborted", "The query was cancelled.");
  const allowed = new Set(scope.employeeIds);
  const dataset = shouldUseDemoWorkforceSource(identity.orgId) ? loadDemoWorkforceDataset() : null;
  const jsonRaw = dataset ? buildDemoWorkforceAnalytics(180, { orgId: identity.orgId, scope: identity.scope === "self" ? "team" : identity.scope, startDate: dataset.period.startDate, endDate: dataset.period.endDate }).raw : null;
  // The JSON fixture is a separate synthetic source. Organization administrators
  // can inspect that fixture's org; team/self stays tied to the current roster.
  if (jsonRaw && identity.scope === "organization") jsonRaw.employees.forEach((row) => allowed.add(row.id));
  const db = newDb({ noErrorDiagnostic: true });
  db.public.registerFunction({ name: "round", args: [DataType.float, DataType.integer], returns: DataType.float, implementation: (number: number, precision: number) => Math.round(number * 10 ** precision) / 10 ** precision });
  for (const type of [DataType.timestamp, DataType.timestamptz]) db.public.registerFunction({ name: "date_trunc", args: [DataType.text, type], returns: type, implementation: (unit: string, value: Date) => {
    const date = new Date(value);
    if (unit === "month") date.setUTCDate(1);
    else if (unit === "year") { date.setUTCMonth(0); date.setUTCDate(1); }
    else if (unit === "week") date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    else if (unit !== "day") throw new Error("Unsupported date_trunc unit");
    date.setUTCHours(0, 0, 0, 0); return date;
  } });
  for (const name of new Set(sources)) {
    if (name === "hr_payroll" && !scope.canViewPayroll) return failure("demo", "scope_denied", "Payroll is outside your permissions.");
    let input: unknown[] = [];
    if (name === "hr_employees") input = (jsonRaw?.employees ?? scope.employees).filter((row) => allowed.has(row.id)).map((employee) => ({ ...employee, employee_id: employee.id }));
    if (name === "hr_attendance") input = (jsonRaw?.attendance ?? await listAttendanceLogs(identity.orgId)).filter((row) => allowed.has(row.employee_id)).map((row) => ({ ...row, date: new Intl.DateTimeFormat("en-CA", { timeZone: dataset?.organization.timezone ?? scope.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(row.timestamp)) }));
    if (name === "hr_leave") input = (jsonRaw?.leaveRequests ?? await listLeaveRequestsForOrg(identity.orgId)).filter((row) => allowed.has(row.employee_id));
    if (name === "hr_overtime") input = (jsonRaw?.overtimeRequests ?? await listOvertimeRequestsForOrg(identity.orgId)).filter((row) => allowed.has(row.employee_id));
    if (name === "hr_contacts") input = (jsonRaw?.contactRequests ?? await listContactRequestsForOrg(identity.orgId)).filter((row) => allowed.has(row.employee_id));
    if (name === "hr_schedule") {
      if (jsonRaw && dataset) {
        const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
        const hours = (((minutes(dataset.shift.end) - minutes(dataset.shift.start) + 1440) % 1440) - dataset.shift.breakMinutes) / 60;
        input = jsonRaw.employeeShifts.filter((row) => allowed.has(row.employee_id)).map((row) => ({ employee_id: row.employee_id, date: row.date, entry_type: "work", hours, is_supervisor_override: false }));
      } else input = (await Promise.all(scope.employeeIds.map((id) => listScheduleEntries(id, "1900-01-01", "9999-12-31")))).flat();
    }
    if (name === "hr_payroll") input = (jsonRaw?.payrolls ?? await listPayrolls(identity.orgId)).filter((row) => allowed.has(row.employee_id));
    const schema = SQL_SOURCES[name];
    // Demo records have human-readable non-UUID IDs. Their keys remain text;
    // real Postgres sources retain UUID types. No sensitive columns are loaded.
    db.public.none(`CREATE TABLE ${name} (${Object.entries(schema).map(([column, type]) => `${column} ${type === "uuid" ? "text" : type}`).join(", ")})`);
    const table = db.public.getTable(name);
    for (const raw of input) {
      const row = raw as Record<string, unknown>;
      // Explicit projection prevents even SELECT * from exposing raw employee data.
      table.insert(Object.fromEntries(Object.keys(schema).map((column) => [column, row[column] ?? null])));
    }
  }
  const started = Date.now();
  const result = runInNewContext("database.public.many(query)", { database: db, query: sql }, { timeout: 3_000 }) as Record<string, unknown>[];
  if (signal?.aborted || Date.now() - started > 3_000) return failure("demo", "timeout", "The query exceeded its time limit. Simplify the JOIN or aggregation.");
  return boundedResult(result, "demo");
}

export async function executeScopedSql(identity: AgentIdentity, sql: string, signal?: AbortSignal): Promise<ScopedSqlResult> {
  const source = isDemoMode() ? "demo" : "supabase";
  const deadline = AbortSignal.timeout(3_500);
  const querySignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const validated = validateScopedSql(sql, identity.canViewPayroll && identity.scope === "organization");
    if (source === "demo") return await executeDemo(identity, validated.sql, validated.sources, querySignal);
    const value = await callAIDataRpc<ScopedSqlResult>("execute_ai_readonly_query", {
      p_org_id: identity.orgId, p_actor_employee_id: identity.actorEmployeeId, p_actor_kind: identity.actorKind,
      p_scope: identity.scope, p_can_view_payroll: identity.canViewPayroll, p_sql: validated.sql,
    }, querySignal);
    if (!value || typeof value.ok !== "boolean") return failure(source, "source_unavailable", "The SQL tool returned an invalid response.");
    if (!value.ok) return failure(source, value.error?.code ?? "query_error", value.error?.message ?? "Correct the SELECT using the SQL catalog.");
    const bounded = boundedResult(value.rows ?? [], source);
    return { ...bounded, truncated: value.truncated || bounded.truncated };
  } catch (error) {
    if (deadline.aborted && !signal?.aborted) return failure(source, "timeout", "The SQL service exceeded its time limit. Simplify the query and retry.");
    if (error instanceof SqlPolicyError) return failure(source, error.code, error.message);
    if (error instanceof AIDataRpcError) {
      if (["PGRST202", "42883", "42P01"].includes(error.code)) return failure(source, "source_unavailable", "SQL tools are unavailable. Apply the v9 agent migration.");
      if (error.code === "57014") return failure(source, "timeout", "The query exceeded 3 seconds. Simplify the JOIN or aggregation.");
      if (error.code === "42501") return failure(source, "scope_denied", "This query is outside your current permissions.");
    }
    if (error instanceof Error && error.message === "scope_denied") return failure(source, "scope_denied", "Your authorization scope has changed. Start a new conversation.");
    if (error instanceof Error && "code" in error && error.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") return failure(source, "timeout", "The query exceeded 3 seconds. Simplify the JOIN or aggregation.");
    return failure(source, signal?.aborted ? "aborted" : "query_error", "The SELECT could not run. Check catalog columns, types, JOINs, and aggregate grouping.");
  }
}
