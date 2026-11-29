// Offline integration checks of actual modules with synthetic HR repositories.
// No environment files, providers, Supabase connections, or real PII are read.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.env.NODE_ENV = "test";
const requirePackage = createRequire(resolve(root, "package.json"));
const cache = new Map();
let demo = true;
const org = { id: "org-a", is_active: true, tier: "enterprise", timezone: "Asia/Bangkok", owner_employee_id: "owner-a" };
const owner = { id: "owner-a", org_id: org.id, employee_code: "OWNER", name_th: "Synthetic owner", role: "executive", account_status: "active", is_supervisor: true };
const supervisor = { id: "supervisor-a", org_id: org.id, employee_code: "LEAD", name_th: "Synthetic lead", role: "supervisor", account_status: "active", is_supervisor: true };
const member = { id: "member-a", org_id: org.id, employee_code: "TEAM", name_th: "Synthetic team member", role: "employee", account_status: "active", base_salary: 999999, national_id: "PRIVATE", bank_account: "PRIVATE" };
const other = { id: "other-b", org_id: "org-b", employee_code: "OUTSIDE", name_th: "Other tenant", role: "employee", account_status: "active" };
const employees = [owner, supervisor, member, other];
const demoData = { AI_CHAT_SESSIONS: [], AI_CHAT_TURNS: [] };
class AIDataRpcError extends Error { constructor(code) { super("Synthetic unavailable RPC"); this.code = code; } }
const data = {
  AIDataRpcError, isDemoMode: () => demo,
  callAIDataRpc: async () => { throw new AIDataRpcError("PGRST202"); },
  getOrganizationById: async (id) => id === org.id ? org : null,
  getEmployeeById: async (id) => employees.find((row) => row.id === id),
  listEmployeesForOrg: async (id) => employees.filter((row) => row.org_id === id),
  // Deliberately polluted roster: the scope boundary must remove other tenant.
  listTeamForSupervisor: async () => [member, other],
  listAttendanceLogs: async () => [supervisor, member, other].map((row, i) => ({ id: `attendance-${i}`, employee_id: row.id, timestamp: "2026-07-15T01:00:00Z", type: "in", status: "ontime", source: "liff", geofence_result: "inside" })),
  listLeaveRequestsForOrg: async () => [], listOvertimeRequestsForOrg: async () => [], listContactRequestsForOrg: async () => [],
  listScheduleEntries: async () => [],
  listPayrolls: async () => [{ employee_id: member.id, month_year: "2026-07", net_pay: 12345 }],
};
function load(file) {
  const absolute = resolve(root, file);
  if (cache.has(absolute)) return cache.get(absolute).exports;
  const module = { exports: {} };
  cache.set(absolute, module);
  const output = ts.transpileModule(readFileSync(absolute, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  function requireModule(name) {
    if (name === "server-only") return {};
    if (name === "@/lib/data") return data;
    if (name === "@/lib/demo-data") return demoData;
    if (name === "@/lib/demo-workforce") return { shouldUseDemoWorkforceSource: () => false };
    if (name.startsWith("@/")) return load(`src/${name.slice(2)}.ts`);
    if (name.startsWith(".")) return load(resolve(dirname(absolute), `${name}.ts`));
    return requirePackage(name);
  }
  vm.runInThisContext(`(function(require,module,exports){${output}\n})`, { filename: absolute })(requireModule, module, module.exports);
  return module.exports;
}

const policy = load("src/lib/ai/sql-policy.ts");
const sql = load("src/lib/ai/sql-executor.ts");
const chat = load("src/lib/ai/chat-store.ts");
const team = { orgId: org.id, actorEmployeeId: supervisor.id, actorKind: "employee", actorKey: `employee:${supervisor.id}`, scope: "team", canViewPayroll: false, channel: "web", employeeIds: [other.id] };
const admin = { ...team, actorEmployeeId: owner.id, actorKey: `employee:${owner.id}`, scope: "organization", canViewPayroll: true };

for (const query of [
  "SELECT * FROM constructor", "SELECT * FROM __proto__", "SELECT constructor FROM hr_employees",
  "DELETE FROM hr_employees", "SELECT * FROM public.employees", "SELECT * FROM pg_catalog.pg_roles",
  "SELECT pg_sleep(9) FROM hr_employees", "SELECT set_config('role','postgres',true) FROM hr_employees",
  "SELECT national_id FROM hr_employees", "SELECT base_salary FROM hr_employees", "SELECT * FROM hr_payroll",
  "SELECT count(*) FROM hr_employees; DELETE FROM hr_employees", "WITH x AS (DELETE FROM employees RETURNING *) SELECT * FROM x",
  "SELECT * FROM hr_employees FOR UPDATE", "SELECT * FROM (SELECT * FROM hr_employees) x",
  "SELECT employee_code::regclass FROM hr_employees", "SELECT * FROM hr_employees e CROSS JOIN hr_attendance a",
  "SELECT generate_series(1,999999999) FROM hr_employees",
]) assert.throws(() => policy.validateScopedSql(query, false), policy.SqlPolicyError, query);
const safe = policy.validateScopedSql("SELECT e.employee_code, count(a.id) AS recorded FROM hr_employees e LEFT JOIN hr_attendance a ON e.employee_id=a.employee_id GROUP BY e.employee_code ORDER BY recorded DESC", false);
assert.match(safe.sql, /LIMIT \(201\)/);
assert.doesNotThrow(() => policy.validateScopedSql("SELECT count(*) AS total FROM hr_attendance WHERE date >= DATE '2026-07-01'", false));

const result = await sql.executeScopedSql(team, "SELECT * FROM hr_employees ORDER BY employee_code");
assert.equal(result.ok, true, JSON.stringify(result));
assert.deepEqual(result.rows.map((row) => row.employee_code).sort(), ["TEAM"]);
assert.ok(result.rows.every((row) => !("base_salary" in row) && !("national_id" in row) && !("bank_account" in row)));
const count = await sql.executeScopedSql(team, "SELECT count(*) AS total FROM hr_attendance");
assert.equal(count.ok, true, JSON.stringify(count));
assert.equal(count.rows[0].total, 1);
const joined = await sql.executeScopedSql(team, safe.sql);
assert.equal(joined.ok, true, JSON.stringify(joined));
assert.equal(joined.rows.length, 1);
const payrollDenied = await sql.executeScopedSql(team, "SELECT net_pay FROM hr_payroll");
assert.equal(payrollDenied.error.code, "invalid_sql");
const payroll = await sql.executeScopedSql(admin, "SELECT sum(net_pay) AS total FROM hr_payroll");
assert.equal(payroll.ok, true, JSON.stringify(payroll));
assert.equal(payroll.rows[0].total, 12345);
const forgedScope = await sql.executeScopedSql({ ...team, scope: "organization", canViewPayroll: true }, "SELECT * FROM hr_employees");
assert.equal(forgedScope.error.code, "scope_denied");
assert.equal((await sql.executeScopedSql(team, "SELECT unknown_column FROM hr_employees")).ok, false);
assert.equal((await sql.executeScopedSql(team, "SELECT count(*) AS total FROM hr_employees")).ok, true);

const [first, concurrent] = await Promise.all([chat.beginChatTurn(team, { requestId: "turn-1", message: "Question one" }), chat.beginChatTurn(team, { requestId: "turn-2", message: "Question two" })]);
assert.equal(first.status, "acquired"); assert.equal(concurrent.status, "busy");
assert.equal(await chat.completeChatTurn(team, first, { answer: "Answer one", report: { title: "Synthetic report" } }), true);
const duplicate = await chat.beginChatTurn(team, { requestId: "turn-1", message: "Question one" });
assert.equal(duplicate.status, "duplicate"); assert.equal(duplicate.cachedAnswer, "Answer one");
assert.equal(duplicate.cachedMetadata.report.title, "Synthetic report");
await assert.rejects(chat.beginChatTurn(team, { requestId: "turn-1", message: "Different question" }));
assert.deepEqual((await chat.getChatSession({ ...team, channel: "line" })).messages.map((row) => row.content), ["Question one", "Answer one"]);
const pending = await chat.beginChatTurn(team, { requestId: "turn-3", message: "Pending question" });
const reset = await chat.resetChatSession(team);
assert.notEqual(reset.session.id, first.session.id); assert.deepEqual(reset.messages, []);
assert.equal(await chat.completeChatTurn(team, pending, { answer: "Stale answer after reset" }), false);
assert.deepEqual((await chat.getChatSession(team)).messages, []);
const separate = await chat.getChatSession(admin);
assert.notEqual(separate.session.id, reset.session.id); assert.deepEqual(separate.messages, []);
const expiryRecord = demoData.AI_CHAT_SESSIONS.find((row) => row.session.id === reset.session.id);
expiryRecord.session.idleExpiresAt = "2000-01-01T00:00:00.000Z";
const afterExpiry = await chat.getChatSession(team); assert.notEqual(afterExpiry.session.id, reset.session.id);
const roleBefore = await chat.getChatSession(admin);
owner.role = "employee"; org.owner_employee_id = null;
const narrowed = await chat.getChatSession({ ...admin, scope: "self", canViewPayroll: false });
assert.notEqual(narrowed.session.id, roleBefore.session.id); assert.deepEqual(narrowed.messages, []);
owner.role = "executive"; org.owner_employee_id = owner.id;
const linkedReport = await chat.beginChatTurn(team, { requestId: "report-turn", message: "Create report" });
assert.equal(await chat.completeChatTurn(team, linkedReport, { answer: "Report ready", report: { summary: "x".repeat(40_000) }, metadata: { reportUrl: "/dashboard/ai-reports/synthetic-signed-token" } }), true);
const linkedHistory = await chat.getChatSession(team);
assert.equal(linkedHistory.messages.at(-1).reportUrl, "/dashboard/ai-reports/synthetic-signed-token");
assert.equal(demoData.AI_CHAT_TURNS.find((row) => row.id === linkedReport.turnId).metadata.report, undefined, "A signed report URL is persisted without a duplicate full report payload");

const storedCount = demoData.AI_CHAT_SESSIONS.length;
demo = false;
await assert.rejects(chat.getChatSession(team), chat.ChatStoreUnavailableError);
assert.equal(demoData.AI_CHAT_SESSIONS.length, storedCount, "Unavailable production storage must never fall back to demo");
assert.equal((await sql.executeScopedSql(team, "SELECT count(*) AS total FROM hr_employees")).error.code, "source_unavailable");
demo = true; process.env.NODE_ENV = "production";
await assert.rejects(chat.getChatSession(team), chat.ChatStoreUnavailableError);
assert.equal(demoData.AI_CHAT_SESSIONS.length, storedCount, "Production conversations must never use ephemeral demo memory");
process.env.NODE_ENV = "test";

const migration = readFileSync(resolve(root, "supabase/migrations/v9_supervisor_agent_sessions.sql"), "utf8");
assert.match(migration, /OWNER TO ec_ai_sql_reader/);
assert.match(migration, /NOLOGIN NOINHERIT NOBYPASSRLS/);
assert.match(migration, /ON public\.ai_chat_sessions\(actor_key\) WHERE status = 'active'/);
assert.match(migration, /scope_fingerprint<>ctx->>'fingerprint'/);
assert.match(migration, /s\.lease_token IS DISTINCT FROM p_lease_token/);
assert.match(migration, /octet_length\(item::TEXT\)/);
assert.match(migration, /SET statement_timeout='3s'/);
console.log("AI SQL/session checks passed: AST restrictions, scoped real SELECTs, payroll denial, concurrent lease, replay, cross-channel memory, reset race, expiry, role narrowing, and fail-closed production storage.");
