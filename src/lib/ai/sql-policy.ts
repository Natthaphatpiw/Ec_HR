import { parse, toSql, type Expr, type SelectFromStatement } from "pgsql-ast-parser";

export const SQL_ROW_LIMIT = 200;
export const SQL_BYTE_LIMIT = 65_536;
export const SQL_SOURCES = {
  hr_employees: { employee_id: "uuid", employee_code: "text", name_th: "text", name_en: "text", department: "text", position: "text", role: "text", account_status: "text", is_supervisor: "boolean", hire_date: "date", employment_type: "text" },
  hr_attendance: { id: "uuid", employee_id: "uuid", timestamp: "timestamptz", date: "date", type: "text", status: "text", source: "text", geofence_result: "text" },
  hr_leave: { id: "uuid", employee_id: "uuid", leave_type: "text", start_date: "date", end_date: "date", days: "numeric", status: "text" },
  hr_overtime: { id: "uuid", employee_id: "uuid", date: "date", hours: "numeric", status: "text" },
  hr_contacts: { id: "uuid", employee_id: "uuid", requested_date: "date", time_start: "time", time_end: "time", status: "text" },
  hr_schedule: { employee_id: "uuid", date: "date", entry_type: "text", hours: "numeric", is_supervisor_override: "boolean" },
  hr_payroll: { employee_id: "uuid", month_year: "text", base_pay: "numeric", ot_pay: "numeric", gross_pay: "numeric", ssf_deduction: "numeric", tax_deduction: "numeric", other_deductions: "numeric", net_pay: "numeric", calculation_status: "text" },
} as const;
export type SqlSourceName = keyof typeof SQL_SOURCES;
export const SQL_FUNCTIONS = new Set(["count", "sum", "avg", "min", "max", "round", "coalesce", "nullif", "abs", "lower", "upper", "date_trunc"]);
const CASTS = new Set(["text", "date", "timestamp", "timestamptz", "integer", "int", "bigint", "numeric", "decimal", "float", "real", "boolean", "bool"]);
const OPERATORS = new Set(["OR", "AND", "IN", "NOT IN", "LIKE", "NOT LIKE", "ILIKE", "NOT ILIKE", "=", "!=", ">", ">=", "<", "<=", "+", "-", "*", "%", "/", "||", "AT TIME ZONE"]);
const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

export class SqlPolicyError extends Error {
  readonly code = "invalid_sql";
}

/** Parse and regenerate SQL. Never execute the model's original string. */
export function validateScopedSql(sql: string, allowPayroll: boolean): { sql: string; sources: SqlSourceName[] } {
  const reject = (message: string): never => { throw new SqlPolicyError(message); };
  if (!sql.trim() || sql.length > 8_000 || /[\u0000]/.test(sql)) reject("Supply one SELECT statement of at most 8000 characters.");
  let parsed;
  try { parsed = parse(sql); } catch { return reject("Invalid SELECT syntax. Use the documented HR source columns."); }
  if (parsed.length !== 1 || parsed[0].type !== "select") reject("Only a single SELECT is supported; no CTEs, writes, or nested statements.");
  const select = parsed[0] as SelectFromStatement;
  if (!select.columns?.length || select.columns.length > 20) reject("Select at most 20 result columns.");
  if (select.for || select.skip || !select.from?.length || select.from.length > 3) reject("Select from one to three HR sources without locks.");
  const sources: SqlSourceName[] = [];
  const aliases = new Map<string, SqlSourceName>();
  for (const table of select.from ?? []) {
    if (table.type !== "table" || table.name.schema || table.lateral || table.name.columnNames) reject("Only unqualified HR source tables are allowed.");
    if (table.type !== "table") continue;
    const name = table.name.name as SqlSourceName;
    if (!Object.hasOwn(SQL_SOURCES, name) || (name === "hr_payroll" && !allowPayroll)) reject("That data source is outside your permissions or the SQL catalog.");
    const alias = table.name.alias ?? name;
    if (!IDENTIFIER.test(alias) || alias.startsWith("pg_") || aliases.has(alias)) reject("Use distinct simple lowercase table aliases.");
    aliases.set(alias, name);
    sources.push(name);
    if (sources.length > 1 && (!table.join || table.join.type === "CROSS JOIN" || (!table.join.on && !table.join.using?.length))) reject("Every additional source needs a bounded JOIN with ON or USING.");
  }
  const outputAliases = new Set((select.columns ?? []).flatMap((column) => column.alias ? [column.alias.name] : []));
  if ([...outputAliases].some((alias) => !IDENTIFIER.test(alias) || alias.startsWith("pg_"))) reject("Use simple lowercase result aliases.");
  let nodes = 0;
  function expression(expr: Expr | null | undefined, depth = 0, allowAlias = false): void {
    if (!expr) return;
    if (++nodes > 300 || depth > 20) reject("The query is too complex.");
    const child = (value: Expr | null | undefined) => expression(value, depth + 1, allowAlias);
    switch (expr.type) {
      case "ref": {
        if (expr.table?.schema || (expr.name !== "*" && !IDENTIFIER.test(expr.name))) reject("Only catalog columns are allowed.");
        const candidates = expr.table ? [aliases.get(expr.table.name)] : [...aliases.values()];
        if (expr.table && !candidates[0]) reject("Unknown table alias.");
        if (expr.name !== "*" && !candidates.some((name) => name && Object.hasOwn(SQL_SOURCES[name], expr.name)) && !(allowAlias && outputAliases.has(expr.name))) reject(`Unknown column: ${expr.name.slice(0, 63)}.`);
        return;
      }
      case "integer": case "numeric": if (!Number.isFinite(expr.value) || Math.abs(expr.value) > 1e12) reject("Numeric literal is out of range."); return;
      case "string": if (expr.value.length > 1_000) reject("SQL string literals must be short."); return;
      case "null": case "boolean": return;
      case "keyword": if (!["current_date", "current_timestamp"].includes(expr.keyword)) reject("System/session keywords are forbidden."); return;
      case "binary": if (expr.opSchema || !OPERATORS.has(expr.op)) reject("Unsupported SQL operator."); child(expr.left); child(expr.right); return;
      case "unary": if (expr.opSchema) reject("Custom operators are forbidden."); child(expr.operand); return;
      case "ternary": child(expr.value); child(expr.lo); child(expr.hi); return;
      case "list": if (expr.expressions.length > 100) reject("Too many IN values."); expr.expressions.forEach(child); return;
      case "cast": if (expr.to.kind !== undefined || expr.to.schema || !CASTS.has(expr.to.name) || expr.to.config?.length) reject("Only primitive SQL casts are allowed."); child(expr.operand); return;
      case "constant": if (expr.dataType.kind !== undefined || expr.dataType.schema || !CASTS.has(expr.dataType.name) || expr.dataType.config?.length || typeof expr.value !== "string" || expr.value.length > 1_000) reject("Only short primitive typed literals are allowed."); return;
      case "call":
        if (expr.function.schema || !SQL_FUNCTIONS.has(expr.function.name) || expr.over || expr.withinGroup || expr.orderBy || expr.filter) reject("Use only simple approved aggregate, text, and date functions.");
        if (expr.args.length > 20) reject("Too many function arguments.");
        expr.args.forEach(child); return;
      case "extract": return reject("Use date_trunc or a primitive date cast for date grouping.");
      case "case": child(expr.value); if (expr.whens.length > 20) reject("Too many CASE branches."); expr.whens.forEach((branch) => { child(branch.when); child(branch.value); }); child(expr.else); return;
      default: reject("This SQL construct is not supported. Use a simple SELECT with JOIN, WHERE and GROUP BY.");
    }
  }
  for (const table of select.from ?? []) {
    if (table.join?.using?.some((column) => !IDENTIFIER.test(column.name) || !sources.every((source) => Object.hasOwn(SQL_SOURCES[source], column.name)))) reject("JOIN USING must reference shared catalog columns.");
    expression(table.join?.on);
  }
  for (const column of select.columns ?? []) expression(column.expr);
  expression(select.where); expression(select.having);
  select.groupBy?.forEach((expr) => expression(expr, 0, true));
  select.orderBy?.forEach((order) => expression(order.by, 0, true));
  if (Array.isArray(select.distinct)) select.distinct.forEach((expr) => expression(expr));
  const limit = select.limit?.limit;
  const offset = select.limit?.offset;
  if (limit && (limit.type !== "integer" || limit.value < 1 || limit.value > 10_000)) reject("LIMIT must be an integer from 1 through 10000.");
  if (offset && (offset.type !== "integer" || offset.value < 0 || offset.value > 10_000)) reject("OFFSET must be an integer from 0 through 10000.");
  select.limit = { limit: { type: "integer", value: Math.min(limit?.type === "integer" ? limit.value : 201, 201) }, ...(offset ? { offset } : {}) };
  return { sql: toSql.statement(select), sources };
}
