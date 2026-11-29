// Actual PostgreSQL (PGlite) checks in an isolated, synthetic, in-memory DB.
// Install @electric-sql/pglite outside the repo, then run:
// PGLITE_MODULE_PATH=/tmp/ec-aihr-pglite-check/node_modules/@electric-sql/pglite node scripts/check-ai-postgres.mjs
// No Supabase environment or connection is used. This never applies live SQL.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, toSql } from "pgsql-ast-parser";
process.on("uncaughtException", (error) => {
  console.error(`${error.code ?? "POSTGRES_CHECK_FAILED"}: ${String(error.message).slice(0, 500)}`);
  if (error.query) console.error(`Synthetic query: ${String(error.query).replace(/\s+/g, " ").slice(0, 180)}`);
  process.exit(1);
});
const require = createRequire(import.meta.url);
if (!process.env.PGLITE_MODULE_PATH) throw new Error("Set PGLITE_MODULE_PATH to a temporary PGlite installation; no real DB connection is accepted.");
const { PGlite } = require(process.env.PGLITE_MODULE_PATH);
const db = new PGlite();
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const org = "11111111-1111-1111-1111-111111111111";
const otherOrg = "22222222-2222-2222-2222-222222222222";
const owner = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1";
const lead = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2";
const member = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa3";
const outsider = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb1";
const bootstrap = `
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE TABLE organizations(id UUID PRIMARY KEY,is_active BOOLEAN,tier TEXT,trial_ends_at TIMESTAMPTZ,owner_employee_id UUID,timezone TEXT);
  CREATE TABLE employees(id UUID PRIMARY KEY,org_id UUID,role TEXT,account_status TEXT,is_supervisor BOOLEAN,subordinate_ids UUID[],leave_supervisor_id UUID,ot_supervisor_id UUID,contact_supervisor_id UUID,employee_code TEXT,name_th TEXT,name_en TEXT,department TEXT,position TEXT,hire_date DATE,employment_type TEXT,base_salary NUMERIC,national_id TEXT,bank_account TEXT);
  CREATE TABLE attendance_logs(id UUID,employee_id UUID,timestamp TIMESTAMPTZ,type TEXT,status TEXT,source TEXT,geofence_result TEXT);
  CREATE TABLE leave_requests(id UUID,employee_id UUID,leave_type TEXT,start_date DATE,end_date DATE,days NUMERIC,status TEXT);
  CREATE TABLE overtime_requests(id UUID,employee_id UUID,date DATE,hours NUMERIC,status TEXT);
  CREATE TABLE contact_requests(id UUID,employee_id UUID,requested_date DATE,time_start TIME,time_end TIME,status TEXT);
  CREATE TABLE schedule_entries(employee_id UUID,date DATE,entry_type TEXT,hours NUMERIC,is_supervisor_override BOOLEAN);
  CREATE TABLE payrolls(employee_id UUID,month_year TEXT,base_pay NUMERIC,ot_pay NUMERIC,gross_pay NUMERIC,ssf_deduction NUMERIC,tax_deduction NUMERIC,other_deductions NUMERIC,net_pay NUMERIC,calculation_status TEXT);
  INSERT INTO organizations VALUES('${org}',TRUE,'enterprise',NULL,'${owner}','Asia/Bangkok'),('${otherOrg}',TRUE,'enterprise',NULL,NULL,'Asia/Bangkok');
  INSERT INTO employees(id,org_id,role,account_status,is_supervisor,employee_code,name_th,base_salary,national_id,bank_account)
    VALUES('${owner}','${org}','executive','active',TRUE,'OWNER','Synthetic owner',NULL,NULL,NULL),
    ('${lead}','${org}','supervisor','active',TRUE,'LEAD','Synthetic lead',NULL,NULL,NULL),
    ('${member}','${org}','employee','active',FALSE,'TEAM','Synthetic member',999999,'PRIVATE','PRIVATE'),
    ('${outsider}','${otherOrg}','employee','active',FALSE,'OUTSIDE','Other tenant',888888,'PRIVATE','PRIVATE');
  UPDATE employees SET subordinate_ids=ARRAY['${member}'::UUID,'${outsider}'::UUID] WHERE id='${lead}';
  INSERT INTO attendance_logs VALUES('${member}','${member}','2026-07-15T01:00:00Z','in','ontime','liff','inside'),('${outsider}','${outsider}','2026-07-15T01:00:00Z','in','ontime','liff','inside');
  INSERT INTO payrolls(employee_id,month_year,net_pay) VALUES('${member}','2026-07',12345),('${outsider}','2026-07',54321);
`;
await db.exec(bootstrap);
const migration = readFileSync(resolve(root, "supabase/migrations/v9_supervisor_agent_sessions.sql"), "utf8");
await db.exec(migration);
await db.exec(migration); // Idempotent DDL, role ownership, grants, and functions.
// Managed Supabase's postgres is not a normal unrestricted superuser. A second
// isolated engine uses a CREATEROLE table owner (same SQL, runner name replaced).
const managed = new PGlite();
await managed.exec(bootstrap);
await managed.exec(`CREATE ROLE ec_migration_owner NOLOGIN CREATEROLE;
  GRANT ec_migration_owner TO postgres;
  GRANT CREATE ON DATABASE postgres TO ec_migration_owner;
  GRANT CREATE,USAGE ON SCHEMA public TO ec_migration_owner;
  DO $$ DECLARE r RECORD; BEGIN FOR r IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO ec_migration_owner',r.tablename);
  END LOOP; END $$;
  SET ROLE ec_migration_owner;`);
try { await managed.exec(migration.replaceAll(/\bpostgres\b/g, "ec_migration_owner")); }
catch (error) { throw new Error(`Managed CREATEROLE migration failed: ${error.code} ${error.message}`); }
await managed.close();

async function query(sql, parameters = []) { return (await db.query(sql, parameters)).rows; }
async function scoped(sql, actor = lead, scope = "team", payroll = false) {
  const canonical = toSql.statement(parse(sql)[0]);
  const rows = await query("SELECT public.execute_ai_readonly_query($1::UUID,$2::UUID,'employee',$3::TEXT,$4::BOOLEAN,$5::TEXT) AS result", [org, actor, scope, payroll, canonical]);
  return rows[0].result;
}
await db.exec("SET ROLE service_role");
const authoritativeScope = (await query("SELECT public.ai_agent_scope($1::UUID,$2::UUID,'employee','team',FALSE) AS result", [org, lead]))[0].result;
assert.deepEqual(authoritativeScope.employeeIds, [member]);
assert.equal(authoritativeScope.fingerprint.length, 32);
let result = await scoped("SELECT * FROM hr_employees");
assert.equal(result.ok, true, JSON.stringify(result));
assert.deepEqual(result.rows.map((row) => row.employee_code), ["TEAM"]);
assert.ok(!("base_salary" in result.rows[0]) && !("national_id" in result.rows[0]) && !("bank_account" in result.rows[0]));
for (const sql of [
  "SELECT count(*) AS total FROM hr_employees",
  "SELECT e.employee_code, count(a.id) AS recorded FROM hr_employees e LEFT JOIN hr_attendance a ON e.employee_id=a.employee_id GROUP BY e.employee_code",
  "SELECT count(*) AS total FROM hr_attendance WHERE date >= DATE '2026-07-01'",
  "SELECT date_trunc('month',timestamp) AS month, count(*) AS total FROM hr_attendance GROUP BY month",
]) { result = await scoped(sql); assert.equal(result.ok, true, `${sql}: ${JSON.stringify(result)}`); assert.equal(result.rowCount, 1); }
assert.equal((await scoped("SELECT * FROM hr_payroll")).error.code, "scope_denied");
assert.equal((await scoped("SELECT * FROM hr_employees", lead, "organization", true)).error.code, "scope_denied");
const payroll = await scoped("SELECT sum(net_pay) AS total FROM hr_payroll", owner, "organization", true);
assert.equal(payroll.ok, true, JSON.stringify(payroll)); assert.equal(payroll.rows[0].total, 12345);
for (const sql of ["SELECT * FROM public.employees", "SELECT * FROM pg_catalog.pg_roles", "SELECT pg_sleep(1) FROM hr_employees", "SELECT set_config('role','postgres',true) FROM hr_employees", "SELECT * FROM hr_employees; DELETE FROM employees", "WITH x AS (SELECT * FROM hr_employees) SELECT * FROM x"]) {
  const raw = (await query("SELECT public.execute_ai_readonly_query($1::UUID,$2::UUID,'employee','team',FALSE,$3::TEXT) AS result", [org, lead, sql]))[0].result;
  assert.equal(raw.ok, false, `Independent DB guard accepted: ${sql}`);
}
async function session(reset = false, actor = lead, scope = "team") {
  return (await query("SELECT public.ai_chat_get_session($1::UUID,$2::UUID,'employee',$3::TEXT,FALSE,28800,604800,$4::BOOLEAN) AS result", [org, actor, scope, reset]))[0].result;
}
async function begin(id, message, channel = "web") {
  return (await query("SELECT public.ai_chat_begin_turn($1::UUID,$2::UUID,'employee','team',FALSE,$3::TEXT,$4::TEXT,$5::TEXT) AS result", [org, lead, channel, id, message]))[0].result;
}
async function finish(turn, answer) {
  return (await query("SELECT public.ai_chat_finish_turn($1::UUID,$2::UUID,'employee','team',FALSE,$3::UUID,$4::UUID,$5::UUID,$6::TEXT,$7::JSONB) AS result", [org, lead, turn.session.id, turn.turnId, turn.leaseToken, answer, JSON.stringify({ reportUrl: "/dashboard/ai-reports/synthetic" })]))[0].result;
}
const first = await begin("first", "Question one"); assert.equal(first.status, "acquired");
assert.equal((await begin("second", "Question two")).status, "busy");
assert.equal(await finish(first, "Answer one"), true);
const duplicate = await begin("first", "Question one", "line");
assert.equal(duplicate.status, "duplicate"); assert.equal(duplicate.cachedAnswer, "Answer one");
assert.equal((await session()).messages[1].reportUrl, "/dashboard/ai-reports/synthetic");
const pending = await begin("third", "Question pending");
const reset = await session(true); assert.notEqual(reset.session.id, first.session.id); assert.deepEqual(reset.messages, []);
assert.equal(await finish(pending, "Stale answer"), false);
await db.exec("RESET ROLE");
const active = await query("SELECT actor_key,count(*)::INTEGER AS count FROM public.ai_chat_sessions WHERE status='active' GROUP BY actor_key");
assert.ok(active.every((row) => row.count === 1));
const permissions = (await query("SELECT has_table_privilege('ec_ai_sql_reader','public.employees','SELECT') AS base_read,has_function_privilege('anon','public.execute_ai_readonly_query(UUID,UUID,TEXT,TEXT,BOOLEAN,TEXT)','EXECUTE') AS anon_rpc,pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE oid='ai_private.execute_select(TEXT)'::regprocedure"))[0];
assert.deepEqual(permissions, { base_read: false, anon_rpc: false, owner: "ec_ai_sql_reader" });
await assert.rejects(query("SELECT ai_private.execute_select('SELECT * FROM public.employees')"), /permission denied/);
await db.exec(`UPDATE public.ai_chat_sessions SET idle_expires_at=NOW()-INTERVAL '1 second' WHERE id='${reset.session.id}'`);
const expired = await session(); assert.notEqual(expired.session.id, reset.session.id);
const adminSession = await session(false, owner, "organization");
await db.exec(`UPDATE public.employees SET role='supervisor' WHERE id='${owner}'; UPDATE public.organizations SET owner_employee_id=NULL WHERE id='${org}'`);
const narrowed = await session(false, owner, "team"); assert.notEqual(narrowed.session.id, adminSession.session.id); assert.deepEqual(narrowed.messages, []);
await db.exec(`UPDATE public.employees SET role='executive' WHERE id='${owner}'; UPDATE public.organizations SET owner_employee_id='${owner}' WHERE id='${org}'`);
await db.query("UPDATE employees SET name_th=repeat('ก',30000) WHERE id=$1::UUID", [member]);
const byteLimited = await scoped("SELECT name_th FROM hr_employees", owner, "organization");
assert.equal(byteLimited.ok, true); assert.equal(byteLimited.truncated, true);
assert.ok(Buffer.byteLength(JSON.stringify(byteLimited)) < 65_536);

// An actual timeout probe. PGlite runs PostgreSQL in WASM, so report the observed
// behavior instead of pretending the Supabase REST timer is tested here.
const started = Date.now(); let cancelled = false;
try { await query("SELECT ai_private.execute_select('SELECT pg_sleep(4)')"); }
catch (error) { cancelled = error.code === "57014" || /statement timeout/.test(error.message); }
console.log(`PostgreSQL function timeout probe: cancelled=${cancelled}, elapsedMs=${Date.now() - started}. Supabase REST must apply the function statement_timeout before execution.`);
await db.exec("SET statement_timeout='3s'");
const hoistedStarted = Date.now(); let hoistedCancelled = false;
try { await query("SELECT ai_private.execute_select('SELECT pg_sleep(4)')"); }
catch (error) { hoistedCancelled = error.code === "57014" || /statement timeout/.test(error.message); }
await db.exec("RESET statement_timeout");
console.log(`PostgreSQL pre-execution timeout probe: cancelled=${hoistedCancelled}, elapsedMs=${Date.now() - hoistedStarted}. This emulates PostgREST hoisting.`);
if (!hoistedCancelled) console.log("PGlite WASM did not enforce even the pre-execution timer. Native Supabase/PostgREST timeout cancellation remains unverified by this isolated test.");
await db.close();
console.log("Actual PostgreSQL checks passed: v9 applies twice and under a non-superuser CREATEROLE owner; canonical SELECTs, independent DB guard, role ACL, tenant/team/payroll isolation, durable replay, leases, reset race, expiry, role narrowing, and UTF-8 byte cap.");
