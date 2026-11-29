// Runs the real data layer, LINE approval service and AI scope in in-memory
// demo mode (no database, no LINE, no model) and checks the tenant guards a
// self-serve trial depends on: no joining a company by name, decisions are
// final and made only by active members of the same organization, invites
// stop with their issuer, profile pay fields stay with HR, and the assistant
// only reads what the caller may see.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const nodeRequire = createRequire(import.meta.url);

process.env.DEMO_MODE = "true";
for (const key of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "LINE_CHANNEL_ACCESS_TOKEN", "ANTHROPIC_API_KEY", "DEMO_LIFF_EMPLOYEE_MAP"]) {
  delete process.env[key];
}

const quiet = { log() {}, info() {}, warn() {}, error() {} };
// The signed-in LINE user, the LINE messages "sent", and HTTP responses are all simulated.
const session = { lineUserId: undefined };
const line = { pushes: [], replies: [] };
const stubs = new Map([
  ["server-only", {}],
  ["next/server", {
    NextResponse: {
      json: (body, init) => new Response(JSON.stringify(body), { status: init?.status ?? 200, headers: { "content-type": "application/json" } }),
    },
  }],
  [path.join(root, "src/lib/supabase/admin.ts"), {
    hasSupabaseConfig: () => false,
    supabaseAdmin: () => { throw new Error("This check never uses a database."); },
  }],
  [path.join(root, "src/lib/liff-session.ts"), { getLiffUserIdFromCookie: async () => session.lineUserId }],
  [path.join(root, "src/lib/line/client.ts"), {
    verifyLineSignature: () => true,
    pushFlex: async (to, message) => { line.pushes.push({ to, altText: message?.altText }); return { ok: true, demo: true }; },
    replyFlex: async (replyToken, message) => { line.replies.push({ replyToken, flex: message?.altText }); return { ok: true, demo: true }; },
    replyText: async (replyToken, text) => { line.replies.push({ replyToken, text }); return { ok: true, demo: true }; },
  }],
]);
const cache = new Map();

function resolve(specifier, fromFile) {
  let target;
  if (specifier.startsWith("@/")) target = path.join(root, "src", specifier.slice(2));
  else if (specifier.startsWith(".")) target = path.resolve(path.dirname(fromFile), specifier);
  else return null;
  for (const candidate of [target, `${target}.ts`, `${target}.tsx`, path.join(target, "index.ts")]) {
    if (stubs.has(candidate)) return candidate;
    if (candidate !== target && existsSync(candidate)) return candidate;
  }
  return null;
}

function load(file) {
  if (stubs.has(file)) return stubs.get(file);
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} };
  cache.set(file, module);
  const compiled = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const localRequire = (specifier) => {
    if (stubs.has(specifier)) return stubs.get(specifier);
    const resolved = resolve(specifier, file);
    return resolved ? load(resolved) : nodeRequire(specifier);
  };
  new Function("exports", "require", "module", "__filename", "__dirname", "console", compiled)(
    module.exports, localRequire, module, file, path.dirname(file), quiet,
  );
  return module.exports;
}

const src = (relative) => path.join(root, "src", relative);
const data = load(src("lib/data.ts"));
const demo = load(src("lib/demo-data.ts"));
const approvals = load(src("lib/line/approvals.ts"));
const scopes = load(src("lib/mastra/scope.ts"));
const { getToolByName } = load(src("lib/mastra/tools.ts"));
const actors = load(src("lib/liff-actor.ts"));
const webhook = load(src("app/api/line/webhook/route.ts"));

async function lineEvent(event) {
  const before = line.replies.length;
  const response = await webhook.POST(new Request("http://local.test/api/line/webhook", {
    method: "POST",
    body: JSON.stringify({ events: [{ replyToken: `rt-${Math.random()}`, timestamp: 0, ...event }] }),
  }));
  assert.equal(response.status, 200);
  return line.replies.slice(before);
}
const postback = (userId, data) => lineEvent({ type: "postback", source: { type: "user", userId }, postback: { data } });
const tokensFor = (requestId) => demo.ACTION_TOKENS.filter((token) => token.request_id === requestId);

const byCode = (code) => demo.EMPLOYEES.find((employee) => employee.employee_code === code);
const EMP001 = byCode("EMP001"); // employee, reports to EMP002
const EMP002 = byCode("EMP002"); // team supervisor
const EMP004 = byCode("EMP004"); // HR
const EMP008 = byCode("EMP008"); // owner of the demo organization
const lineId = (n) => `U${n.toString(16).padStart(32, "0")}`;
const applicant = (overrides) => ({
  display_name: "Synthetic", name_th: "Synthetic applicant", phone: "0000000000", pdpa_consent: true, ...overrides,
});

// 1. Owner registration only opens new companies; a taken name is refused.
const orgsBefore = demo.ORGANIZATIONS.length;
const employeesBefore = demo.EMPLOYEES.length;
for (const name of [demo.ORGANIZATION.business_name, `  ${demo.ORGANIZATION.business_name.toUpperCase()}  `]) {
  const result = await data.registerSupervisor(applicant({ line_user_id: lineId(1), business_name: name }));
  assert.equal(result.ok, false);
  assert.match(result.message, /ลิงก์คำเชิญ/);
  assert.equal(result.employee, undefined);
  assert.equal(result.organization, undefined);
}
assert.equal(demo.ORGANIZATIONS.length, orgsBefore);
assert.equal(demo.EMPLOYEES.length, employeesBefore);

const opened = await data.registerSupervisor(applicant({ line_user_id: lineId(2), business_name: "Synthetic Trial Co" }));
assert.equal(opened.ok, true);
assert.equal(opened.activated, true);
assert.ok(opened.invite?.token);
const trialOrg = opened.organization;
const trialOwner = opened.employee;
assert.equal(trialOwner.account_status, "active");
assert.equal(trialOrg.owner_employee_id, trialOwner.id);
assert.equal(trialOrg.tier, "free");

// 2. A new member joins only through the invite; the owner reviews them.
const joined = await data.registerEmployee(applicant({ line_user_id: lineId(3), invite_token: opened.invite.token }));
assert.equal(joined.ok, true);
assert.equal(joined.employee.org_id, trialOrg.id);
assert.equal(joined.employee.account_status, "pending_review");
const reviewers = await data.listApprovalAdminsForOrg(trialOrg.id);
assert.deepEqual(reviewers.map((employee) => employee.id), [trialOwner.id]);

// 3. Registration decisions: same organization only, and only once.
const outsider = await approvals.applyDecision("registration", joined.employee.id, "approved", EMP004.id);
assert.equal(outsider.ok, false);
assert.match(outsider.reason, /ไม่ได้อยู่ในองค์กรของคุณ/);
assert.equal((await approvals.applyDecision("registration", joined.employee.id, "approved", trialOwner.id)).ok, true);
const flipped = await approvals.applyDecision("registration", joined.employee.id, "rejected", trialOwner.id, "late reject");
assert.equal(flipped.ok, false);
assert.equal(data.isDemoMode(), true);
assert.equal((await data.getEmployeeById(joined.employee.id)).account_status, "active");

// 4. Leave / OT decisions: same organization, active approver, only once.
const leave = demo.LEAVE_REQUESTS.find((request) => request.status === "pending" && request.supervisor_id === EMP002.id);
assert.ok(leave, "demo data needs a pending leave request for EMP002's team");
const crossTenant = await approvals.applyDecision("leave", leave.id, "approved", trialOwner.id);
assert.equal(crossTenant.ok, false);
assert.equal(leave.status, "pending");
EMP002.account_status = "inactive";
const formerLead = await approvals.applyDecision("leave", leave.id, "approved", EMP002.id);
EMP002.account_status = "active";
assert.equal(formerLead.ok, false);
assert.equal(leave.status, "pending");
assert.equal((await approvals.applyDecision("leave", leave.id, "approved", "system")).ok, false);
assert.equal((await approvals.applyDecision("leave", leave.id, "approved", EMP002.id)).ok, true);
const second = await approvals.applyDecision("leave", leave.id, "rejected", EMP002.id, "changed my mind");
assert.equal(second.ok, false);
assert.equal(second.reason, "คำขอนี้ถูกพิจารณาไปแล้ว");
assert.equal(leave.status, "approved");
const pendingOt = demo.OVERTIME_REQUESTS.find((request) => request.status === "pending");
assert.ok(pendingOt, "demo data needs a pending OT request");
assert.equal((await approvals.authorizeApprover("overtime", pendingOt.id, trialOwner.id)).ok, false);

// 5. An invite stops working once its issuer is no longer active.
trialOwner.account_status = "inactive";
assert.equal(await data.getOrgInviteByToken(opened.invite.token), undefined);
trialOwner.account_status = "active";
assert.ok(await data.getOrgInviteByToken(opened.invite.token));

// 6. Pending applicants never review anyone.
demo.EMPLOYEES.push({ ...joined.employee, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", line_user_id: lineId(4),
  employee_code: null, account_status: "pending_review", is_supervisor: true, role: "supervisor" });
assert.deepEqual((await data.listApprovalAdminsForOrg(trialOrg.id)).map((employee) => employee.id).sort(),
  [trialOwner.id].sort());

// 7. Profile fields: pay and bank details stay with HR and the owner.
const selfRaise = await data.updateEmployeeProfile(EMP001.id, EMP001.id, { base_salary: (EMP001.base_salary ?? 0) + 50000 });
assert.equal(selfRaise.ok, false);
assert.match(selfRaise.message, /เงินเดือน/);
assert.equal((await data.updateEmployeeProfile(EMP001.id, EMP001.id, { base_salary: EMP001.base_salary })).ok, true);
assert.equal((await data.updateEmployeeProfile(EMP001.id, EMP001.id, { phone: "0811111111" })).ok, true);
assert.equal((await data.updateEmployeeProfile(EMP002.id, EMP001.id, { bank_account: "000-0-00000-0" })).ok, false);
assert.equal((await data.updateEmployeeProfile(EMP002.id, EMP001.id, { department: "Packing" })).ok, true);
assert.equal(await data.getProfileEditPermission(EMP008.id, EMP001.id), "hr");
assert.equal((await data.updateEmployeeProfile(EMP008.id, EMP001.id, { base_salary: 16000 })).ok, true);
assert.equal(await data.getProfileEditPermission(trialOwner.id, EMP001.id), "denied");

// 8. Schedule notices are drained only for the employees just changed.
demo.SCHEDULE_CHANGES.push(
  { id: "change-a", employee_id: EMP001.id, date: "2026-06-01", entry_type: "work", previous_hours: null, new_hours: 8, changed_by_id: EMP002.id, notified_at: null, created_at: "2026-06-01T00:00:00Z" },
  { id: "change-b", employee_id: trialOwner.id, date: "2026-06-01", entry_type: "work", previous_hours: null, new_hours: 8, changed_by_id: trialOwner.id, notified_at: null, created_at: "2026-06-01T00:00:00Z" },
);
assert.deepEqual((await data.listPendingScheduleChanges([EMP001.id])).map((change) => change.id), ["change-a"]);
assert.deepEqual(await data.listPendingScheduleChanges([]), []);

// 9. The assistant reads only what the caller may see.
const selfScope = await scopes.agentScopeForEmployee(EMP001);
const teamScope = await scopes.agentScopeForEmployee(EMP002);
const ownerScope = await scopes.agentScopeForEmployee(EMP008);
const trialScope = await scopes.agentScopeForEmployee(trialOwner);
assert.deepEqual([selfScope.level, teamScope.level, ownerScope.level, trialScope.level], ["self", "team", "organization", "organization"]);
assert.deepEqual([...selfScope.members.keys()], [EMP001.id]);
assert.ok(teamScope.members.has(EMP001.id) && !teamScope.members.has(EMP004.id));
assert.ok(![...trialScope.members.values()].some((employee) => employee.org_id !== trialOrg.id));
assert.ok(!trialScope.members.has(EMP001.id));

const balance = getToolByName("get_leave_balance");
const payroll = getToolByName("get_payroll_summary");
const attendance = getToolByName("list_attendance");
const pending = getToolByName("list_pending_approvals");
assert.ok((await balance.run({ employee_code: "EMP002" }, selfScope)).error);
assert.equal((await balance.run({ employee_code: "EMP001" }, selfScope)).employee_code, "EMP001");
assert.equal((await balance.run({ employee_code: "EMP001" }, teamScope)).employee_code, "EMP001");
assert.ok((await payroll.run({ employee_code: "EMP001" }, teamScope)).error);
assert.ok(Array.isArray(await payroll.run({ employee_code: "EMP001" }, ownerScope)));
for (const tool of ["get_employee", "get_leave_balance", "get_payroll_summary", "list_attendance"]) {
  assert.ok((await getToolByName(tool).run({ employee_code: "EMP001" }, trialScope)).error, `${tool} crossed tenants`);
}
assert.deepEqual(await attendance.run({ date: "2026-05-09" }, trialScope), []);
assert.ok((await attendance.run({ date: "2026-05-09" }, ownerScope)).length > 0, "positive control: the demo day has attendance");
const trialPending = await pending.run({}, trialScope);
assert.deepEqual([trialPending.leaves.length, trialPending.overtime.length], [0, 0]);
const ownerPending = await pending.run({}, ownerScope);
assert.ok(ownerPending.leaves.length + ownerPending.overtime.length > 0, "positive control: the demo org has pending requests");
assert.ok((await getToolByName("predict_absenteeism").run({}, trialScope)).flagged_employees.length === 0);
assert.equal(await scopes.agentScopeForEmployee({ ...EMP001, account_status: "pending_review" }), null);

// 10. The real session gate used by every LIFF action.
session.lineUserId = undefined;
assert.equal((await actors.requireLiffActor()).reason, "session");
session.lineUserId = lineId(99);
assert.equal((await actors.requireLiffActor()).reason, "unregistered");
const waiting = await data.registerEmployee(applicant({ line_user_id: lineId(5), invite_token: opened.invite.token }));
session.lineUserId = lineId(5);
assert.equal((await actors.requireLiffActor()).reason, "inactive");
session.lineUserId = trialOwner.line_user_id;
assert.equal((await actors.requireLiffActor()).ok, true);
const savedTrialEnd = trialOrg.trial_ends_at;
trialOrg.trial_ends_at = new Date(Date.now() - 86_400_000).toISOString();
assert.equal((await actors.requireLiffActor()).reason, "expired");
trialOrg.trial_ends_at = savedTrialEnd;
trialOrg.is_active = false;
assert.equal((await actors.requireLiffActor()).reason, "deactivated");
trialOrg.is_active = true;
EMP002.subordinate_ids = [...(EMP002.subordinate_ids ?? []), waiting.employee.id, trialOwner.id];
const team = (await actors.activeTeamOf(EMP002)).map((member) => member.id);
EMP002.subordinate_ids = EMP002.subordinate_ids.filter((id) => id !== waiting.employee.id && id !== trialOwner.id);
assert.ok(team.includes(EMP001.id) && !team.includes(waiting.employee.id) && !team.includes(trialOwner.id));
session.lineUserId = EMP001.line_user_id;
assert.equal(await scopes.agentScopeForLiffSession(), null, "plain employees have no AI tab");
session.lineUserId = EMP002.line_user_id;
assert.equal((await scopes.agentScopeForLiffSession()).level, "team");

// 11. Joining another company with an inactive row starts a new row; history stays behind.
const EMP003 = byCode("EMP003");
const formerLine = EMP003.line_user_id;
EMP003.account_status = "inactive";
const moved = await data.registerEmployee(applicant({ line_user_id: formerLine, invite_token: opened.invite.token }));
assert.equal(moved.ok, true);
assert.notEqual(moved.employee.id, EMP003.id);
assert.equal(EMP003.org_id, demo.ORGANIZATION.id);
assert.equal(EMP003.line_user_id, null);
assert.equal((await approvals.applyDecision("registration", moved.employee.id, "approved", trialOwner.id)).ok, true);
const trialScopeAfter = await scopes.agentScopeForEmployee(trialOwner);
assert.ok(!trialScopeAfter.members.has(EMP003.id));
assert.deepEqual(await payroll.run({ employee_code: moved.employee.employee_code }, trialScopeAfter), []);

// 12. A request card never goes to a reviewer who can no longer act on it.
const tokenCount = demo.ACTION_TOKENS.length;
EMP002.account_status = "inactive";
const orphaned = await data.createLeaveRequest({ employee_id: EMP001.id, leave_type: "annual", start_date: "2026-12-01", end_date: "2026-12-01", days: 1, reason: "Synthetic" });
line.pushes.length = 0;
const sent = await approvals.notifySupervisorOfLeave(orphaned.id);
EMP002.account_status = "active";
assert.equal(sent.ok, true);
assert.notEqual(sent.supervisor.id, EMP002.id);
assert.notEqual(sent.supervisor.id, EMP001.id);
assert.equal(sent.supervisor.org_id, EMP001.org_id);
assert.equal(sent.supervisor.account_status, "active");
assert.deepEqual(line.pushes.map((push) => push.to), [sent.supervisor.line_user_id]);
assert.ok(demo.ACTION_TOKENS.slice(tokenCount).every((token) => token.intended_user_id === sent.supervisor.id));

// 13. Card clicks: checked before the button is used up, then every button of the request dies.
const fresh = await data.createLeaveRequest({ employee_id: EMP001.id, leave_type: "annual", start_date: "2026-12-02", end_date: "2026-12-02", days: 1, reason: "Synthetic" });
assert.equal((await approvals.notifySupervisorOfLeave(fresh.id)).supervisor.id, EMP002.id);
const approveCard = tokensFor(fresh.id).find((token) => token.action === "approve");
const rejectCard = tokensFor(fresh.id).find((token) => token.action === "reject");
EMP002.account_status = "inactive";
let replies = await postback(EMP002.line_user_id, `action=approve&kind=leave&token=${approveCard.token}`);
EMP002.account_status = "active";
assert.match(replies[0].text, /ไม่มีสิทธิ์/);
assert.equal(approveCard.used_at, null, "a refused click must not use the card up");
replies = await postback(EMP002.line_user_id, `action=approve&kind=registration&token=${approveCard.token}`);
assert.equal(replies[0].text, "ลิงก์ไม่ถูกต้อง");
replies = await postback(EMP001.line_user_id, `action=approve&kind=leave&token=${approveCard.token}`);
assert.match(replies[0].text, /ไม่ได้ส่งถึงคุณ/);
replies = await postback(EMP002.line_user_id, `action=approve&kind=leave&token=${approveCard.token}`);
assert.ok(replies[0].flex, "approval confirmed with a result card");
assert.equal(fresh.status, "approved");
assert.ok(rejectCard.used_at, "the other button is revoked");
replies = await postback(EMP002.line_user_id, `action=reject&kind=leave&token=${rejectCard.token}`);
assert.match(replies[0].text, /ถูกใช้ไปแล้ว/);
assert.equal(fresh.status, "approved");

// 14. A rejected applicant who re-applies cannot be approved by an old card.
const second2 = await data.registerEmployee(applicant({ line_user_id: lineId(6), invite_token: opened.invite.token }));
await approvals.notifyHrOfRegistration(second2.employee.id, [trialOwner]);
const oldApprove = tokensFor(second2.employee.id).find((token) => token.action === "approve");
assert.equal((await approvals.applyDecision("registration", second2.employee.id, "rejected", trialOwner.id, "Synthetic reason")).ok, true);
const again = await data.registerEmployee(applicant({ line_user_id: lineId(6), invite_token: opened.invite.token }));
assert.equal(again.employee.id, second2.employee.id, "same company: the rejected row is reused");
replies = await postback(trialOwner.line_user_id, `action=approve&kind=registration&token=${oldApprove.token}`);
assert.match(replies[0].text, /ถูกใช้ไปแล้ว/);
assert.equal((await data.getEmployeeById(again.employee.id)).account_status, "pending_review");

// 15. The bot answers only one-to-one, and only registered, active people.
const grouped = await lineEvent({ type: "message", source: { type: "group", groupId: "Cgroup", userId: EMP008.line_user_id }, message: { type: "text", id: "m1", text: "payroll EMP001" } });
assert.deepEqual(grouped, []);
const stranger = await lineEvent({ type: "message", source: { type: "user", userId: lineId(77) }, message: { type: "text", id: "m2", text: "payroll EMP001" } });
assert.match(stranger[0].text, /ได้รับอนุมัติแล้ว/);
const own = await lineEvent({ type: "message", source: { type: "user", userId: EMP001.line_user_id }, message: { type: "text", id: "m3", text: "leave balance EMP002" } });
assert.doesNotMatch(own[0].text, /EMP002 leave balance/);

console.log("Tenant guard checks passed: name-based joining refused, decisions final and same-org only, invites end with their issuer, profile pay fields restricted, schedule notices scoped, assistant scoped, real session gate, cross-company re-apply, card routing, click-before-consume, token revocation, one-to-one bot; demo data only.");
