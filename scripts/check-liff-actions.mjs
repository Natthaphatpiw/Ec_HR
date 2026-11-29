// LIFF server actions are public POST endpoints. This check loads every
// feature action with mocked data and proves the caller always comes from the
// verified session (requireLiffActor), never from ids sent by the browser.
// All data access is mocked; nothing touches a database or LINE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TEAMMATE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STRANGER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const FORGED_LINE_ID = `U${"f".repeat(32)}`;

function load(path, modules) {
  const filename = fileURLToPath(new URL(path, import.meta.url));
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const context = vm.createContext({
    exports: {},
    FormData,
    console: { log() {}, warn() {}, error() {} },
    require(name) {
      if (name === "server-only") return {};
      assert.ok(Object.hasOwn(modules, name), `Unexpected import ${name} in ${path}`);
      return modules[name];
    },
  });
  vm.runInContext(compiled, context, { filename });
  return context.exports;
}

function fixture({ signedIn = true, supervisor = false } = {}) {
  const writes = [];
  const me = { id: ME, org_id: ORG, account_status: "active", is_supervisor: supervisor, role: supervisor ? "supervisor" : "employee" };
  const organization = { id: ORG, geofence_enabled: false, geofence_lat: null, geofence_lng: null, geofence_radius: 150 };
  const actor = {
    async requireLiffActor() {
      return signedIn
        ? { ok: true, employee: me, organization }
        : { ok: false, reason: "session", message: "session required" };
    },
    async activeTeamOf() {
      return [{ id: TEAMMATE, org_id: ORG, account_status: "active" }];
    },
    isRecordId: (value) => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value),
  };
  const record = (name) => async (...args) => {
    writes.push([name, ...args]);
    return { id: "request-id", ok: true, message: "ok" };
  };
  const data = {
    recordAttendance: record("recordAttendance"),
    getLastAttendanceLog: async () => undefined,
    createLeaveRequest: record("createLeaveRequest"),
    createOvertimeRequest: record("createOvertimeRequest"),
    createContactRequest: record("createContactRequest"),
    getLeaveBalance: async (id) => ({ id }),
    upsertScheduleEntry: record("upsertScheduleEntry"),
    deleteScheduleEntry: record("deleteScheduleEntry"),
    createSupervisorAssignment: record("createSupervisorAssignment"),
    listPendingScheduleChanges: async () => [],
    markScheduleChangeNotified: async () => undefined,
    getEmployeeById: async (id) => ({ id, org_id: id === STRANGER ? OTHER_ORG : ORG, account_status: "active" }),
    getProfileEditPermission: async (actorId, targetId) => (actorId === targetId ? "self" : targetId === TEAMMATE ? "supervisor" : "denied"),
    updateEmployeeProfile: record("updateEmployeeProfile"),
    regenerateReusableInvite: async (orgId, supervisorId) => ({ token: `${orgId}:${supervisorId}` }),
  };
  const notify = { ok: true };
  const modules = {
    "@/lib/liff-actor": actor,
    "@/lib/data": data,
    "@/lib/utils": { haversineMeters: () => 0 },
    "@/lib/line/approvals": {
      notifySupervisorOfLeave: async () => notify,
      notifySupervisorOfOvertime: async () => notify,
      notifySupervisorOfContact: async () => notify,
    },
    "@/lib/line/client": { pushFlex: async () => ({ ok: true }) },
    "@/lib/line/flex": { buildScheduleChangeCard: () => ({}) },
    "@/lib/profile-policy": { canSeeSensitiveProfile: (role) => role !== "supervisor" },
  };
  return {
    writes,
    checkin: load("../src/app/liff/checkin/actions.ts", modules),
    leave: load("../src/app/liff/request-leave/actions.ts", modules),
    overtime: load("../src/app/liff/request-ot/actions.ts", modules),
    contact: load("../src/app/liff/ai-chat/contact-actions.ts", modules),
    schedule: load("../src/app/liff/my-attendance/schedule/actions.ts", modules),
    profile: load("../src/app/liff/profile/actions.ts", modules),
    invite: load("../src/app/liff/invite/actions.ts", modules),
  };
}

function form(fields) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) fd.set(key, value);
  return fd;
}

// Forged identity fields every action must ignore.
const forged = { lineUserId: FORGED_LINE_ID, employeeId: STRANGER, byId: STRANGER, supervisorId: STRANGER };

// 1. Without a verified session nothing is read or written.
{
  const f = fixture({ signedIn: false });
  assert.equal((await f.checkin.clockAction({ ...forged, type: "in" })).ok, false);
  assert.equal((await f.checkin.loadCheckinStatus(FORGED_LINE_ID)).employeeId, null);
  assert.equal((await f.leave.submitLeaveRequest(form({ ...forged, leaveType: "annual", startDate: "2026-06-01", endDate: "2026-06-02" }))).ok, false);
  assert.equal(await f.leave.fetchMyLeaveBalance(FORGED_LINE_ID), null);
  assert.equal((await f.overtime.submitOvertimeRequest(form({ ...forged, date: "2026-06-01", hours: "2" }))).ok, false);
  assert.equal((await f.contact.submitContactRequest(form({ ...forged, date: "2026-06-01", timeStart: "13:00", timeEnd: "13:30", reason: "Synthetic reason" }))).ok, false);
  assert.equal((await f.schedule.saveScheduleEntry({ ...forged, date: "2026-06-01", entryType: "work", hours: 8 })).ok, false);
  assert.equal((await f.schedule.removeScheduleEntry({ ...forged, date: "2026-06-01", entryType: "work" })).ok, false);
  assert.equal((await f.schedule.saveSupervisorAssignment({ ...forged, date: "2026-06-01", entryType: "work", hours: 8, employeeIds: [TEAMMATE] })).ok, false);
  assert.equal(await f.profile.loadProfileBundle(FORGED_LINE_ID), null);
  assert.equal((await f.profile.loadEmployeeForEdit(ME)).ok, false);
  assert.equal((await f.profile.submitProfilePatch(ME, form({ nameTh: "Synthetic" }))).ok, false);
  assert.equal((await f.invite.regenerateMyInvite()).ok, false);
  assert.deepEqual(f.writes, []);
}

// 2. With a session, every write is for the signed-in employee whatever the browser sent.
{
  const f = fixture();
  assert.equal((await f.checkin.clockAction({ ...forged, type: "in", latitude: 13.7, longitude: 100.5 })).ok, true);
  assert.equal((await f.leave.submitLeaveRequest(form({ ...forged, leaveType: "annual", startDate: "2026-06-01", endDate: "2026-06-02" }))).ok, true);
  assert.equal((await f.overtime.submitOvertimeRequest(form({ ...forged, date: "2026-06-01", hours: "2" }))).ok, true);
  assert.equal((await f.contact.submitContactRequest(form({ ...forged, date: "2026-06-01", timeStart: "13:00", timeEnd: "13:30", reason: "Synthetic reason" }))).ok, true);
  assert.equal((await f.schedule.saveScheduleEntry({ ...forged, isSupervisorOverride: true, date: "2026-06-01", entryType: "work", hours: 8 })).ok, true);
  assert.equal((await f.schedule.removeScheduleEntry({ ...forged, date: "2026-06-01", entryType: "work" })).ok, true);
  const byName = Object.fromEntries(f.writes.map(([name, ...args]) => [name, args]));
  assert.equal(byName.recordAttendance[0].employee_id, ME);
  assert.equal(byName.createLeaveRequest[0].employee_id, ME);
  assert.equal(byName.createOvertimeRequest[0].employee_id, ME);
  assert.equal(byName.createContactRequest[0].employee_id, ME);
  assert.equal(byName.upsertScheduleEntry[0].employee_id, ME);
  assert.equal(byName.upsertScheduleEntry[0].created_by_id, ME);
  assert.equal(byName.upsertScheduleEntry[0].is_supervisor_override, false);
  assert.deepEqual(byName.deleteScheduleEntry.slice(0, 1), [ME]);
  assert.equal(byName.deleteScheduleEntry[3], ME);
}

// 3. Malformed values are refused before any write.
{
  const f = fixture();
  assert.equal((await f.checkin.clockAction({ type: "sideways" })).ok, false);
  assert.equal((await f.leave.submitLeaveRequest(form({ leaveType: "unpaid-forever", startDate: "2026-06-01", endDate: "2026-06-02" }))).ok, false);
  assert.equal((await f.leave.submitLeaveRequest(form({ leaveType: "annual", startDate: "2026-01-01", endDate: "2026-12-31" }))).ok, false);
  assert.equal((await f.overtime.submitOvertimeRequest(form({ date: "not-a-date", hours: "2" }))).ok, false);
  assert.equal((await f.contact.submitContactRequest(form({ date: "2026-06-01", timeStart: "25:00", timeEnd: "26:00", reason: "Synthetic reason" }))).ok, false);
  assert.equal((await f.schedule.saveScheduleEntry({ date: "2026-06-01", entryType: "work", hours: 99 })).ok, false);
  assert.deepEqual(f.writes, []);
}

// 4. Team assignments: supervisors only, and only for their own active team.
{
  const employee = fixture();
  assert.equal((await employee.schedule.saveSupervisorAssignment({ date: "2026-06-01", entryType: "work", hours: 8, employeeIds: [TEAMMATE] })).ok, false);
  const lead = fixture({ supervisor: true });
  assert.equal((await lead.schedule.saveSupervisorAssignment({ ...forged, date: "2026-06-01", entryType: "work", hours: 8, employeeIds: [TEAMMATE, STRANGER] })).ok, false);
  assert.deepEqual(lead.writes, []);
  assert.equal((await lead.schedule.saveSupervisorAssignment({ ...forged, date: "2026-06-01", entryType: "work", hours: 8, employeeIds: [TEAMMATE] })).ok, true);
  assert.equal(lead.writes[0][1].supervisor_id, ME);
  assert.deepEqual([...lead.writes[0][1].employee_ids], [TEAMMATE]);
  assert.equal((await lead.invite.regenerateMyInvite()).token, `${ORG}:${ME}`);
}

// 5. Profiles: edits run as the session employee; supervisors never get pay or ID numbers.
{
  const f = fixture({ supervisor: true });
  assert.equal((await f.profile.loadEmployeeForEdit("not-an-id")).ok, false);
  assert.equal((await f.profile.loadEmployeeForEdit(STRANGER)).ok, false);
  const teammate = await f.profile.loadEmployeeForEdit(TEAMMATE);
  assert.equal(teammate.ok, true);
  assert.equal(teammate.permission, "supervisor");
  assert.equal(teammate.target.base_salary, null);
  assert.equal(teammate.target.bank_account, null);
  assert.equal(teammate.target.national_id, null);
  await f.profile.submitProfilePatch(TEAMMATE, form({ phone: "0000000000", actorLineUserId: FORGED_LINE_ID }));
  const [name, actorId, targetId] = f.writes.at(-1);
  assert.equal(name, "updateEmployeeProfile");
  assert.equal(actorId, ME);
  assert.equal(targetId, TEAMMATE);
}

console.log("LIFF action identity checks passed: 5 scenarios; forged LINE, employee and supervisor ids ignored; all data mocked.");
