// Exercises the actual Agents SDK Runner offline. No env files or provider calls.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const requirePackage = createRequire(resolve(root, "package.json"));
const { ScriptedModel, assistantMessage, functionCall, modelResponder } = requirePackage("@openai/agents/testing");
const cache = new Map();
function load(file) {
  const absolute = resolve(root, file);
  if (cache.has(absolute)) return cache.get(absolute).exports;
  const module = { exports: {} }; cache.set(absolute, module);
  const output = ts.transpileModule(readFileSync(absolute, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  function requireModule(name) {
    if (name === "server-only") return {};
    if (name === "@/lib/data") return {};
    if (name === "./sql-executor") return { executeScopedSql: () => { throw new Error("Tests must inject SQL execution"); }, getScopedSqlCatalog: () => { throw new Error("Tests must inject catalog"); } };
    if (name.startsWith("@/")) return load(`src/${name.slice(2)}.ts`);
    if (name.startsWith(".")) return load(resolve(dirname(absolute), `${name}.ts`));
    return requirePackage(name);
  }
  vm.runInThisContext(`(function(require,module,exports){${output}\n})`, { filename: absolute })(requireModule, module, module.exports);
  return module.exports;
}
const { runSharedAgent, AiRuntimeError, sharedAgentSettings } = load("src/lib/ai/runtime.ts");
const { StagedChatSession } = load("src/lib/ai/session-adapter.ts");
const identity = { orgId: "synthetic-org", actorEmployeeId: "synthetic-user", actorKind: "employee", actorKey: "employee:synthetic-user", scope: "team", employeeIds: ["synthetic-member"], canViewPayroll: false, channel: "web" };
const context = { identity, sessionId: "synthetic-session", history: [], catalog: { sources: [{ name: "hr_attendance", columns: { status: "text" } }] } };
const output = { answer: "พบ 2 รายการ", report: { title: "สรุปข้อมูล", summary: "พบ 2 รายการ", periodLabel: "", metrics: [{ label: "recorded", value: 2, unit: "records", context: "" }], insights: [], charts: [], table: { title: "ข้อมูลที่พบ", columns: ["recorded"], rows: [["2"]] }, sources: [{ label: "ข้อมูลที่ได้รับอนุญาต", detail: "Asia/Bangkok" }] } };
const success = { ok: true, rows: [{ recorded: 2 }], columns: ["recorded"], rowCount: 1, truncated: false, source: "demo" };
const failure = { ok: false, rows: [], rowCount: 0, truncated: false, source: "demo", error: { code: "invalid_sql", message: "Unknown column. Use the catalog." } };
const settings = sharedAgentSettings();
assert.equal(settings.store, process.env.OPENAI_STORE_RESPONSES?.trim().toLowerCase() === "true");
assert.equal(settings.providerData.service_tier, "default");
assert.deepEqual(settings.reasoning, { effort: "medium", mode: "standard", summary: "auto" });

let executions = 0;
const progress = [];
const repaired = new ScriptedModel([
  [functionCall("execute_scoped_sql", { sql: "SELECT missing FROM hr_attendance" }, { callId: "bad-query" })],
  modelResponder((call) => {
    assert.equal(call.request.tracing, false);
    assert.match(JSON.stringify(call.request.input), /bad-query/);
    assert.match(JSON.stringify(call.request.input), /invalid_sql/);
    return [functionCall("execute_scoped_sql", { sql: "SELECT count(*) AS recorded FROM hr_attendance" }, { callId: "repaired-query" })];
  }),
  [assistantMessage(JSON.stringify(output))],
]);
const result = await runSharedAgent({ ...context, message: "สรุปการมาทำงาน", model: repaired,
  executeSql: async () => ++executions === 1 ? failure : success, onProgress: (value) => progress.push(value) });
assert.equal(executions, 2); assert.equal(result.response, output.answer);
assert.deepEqual(result.tools_used, ["execute_scoped_sql"]);
assert.ok(progress.includes("repairing")); repaired.assertComplete();

// Existing SDK session items are read into the real Runner; new writes remain staged.
const stage = new StagedChatSession("synthetic-session", [{ role: "user", content: "หัวข้อที่คุยก่อนหน้า" }, { role: "assistant", content: "บริบทจากคำตอบก่อนหน้า" }]);
assert.equal((await stage.getItems()).length, 2);
await stage.addItems([{ role: "user", content: "ข้อความยังไม่ commit" }]);
assert.equal((await stage.getItems()).length, 3); assert.deepEqual(await stage.getItems(0), []);
const remembered = new ScriptedModel([
  modelResponder((call) => {
    assert.match(JSON.stringify(call.request.input), /หัวข้อที่คุยก่อนหน้า/);
    assert.match(JSON.stringify(call.request.input), /บริบทจากคำตอบก่อนหน้า/);
    return [functionCall("execute_scoped_sql", { sql: "SELECT count(*) AS recorded FROM hr_attendance" }, { callId: "followup" })];
  }), [assistantMessage(JSON.stringify(output))],
]);
await runSharedAgent({ ...context, history: [{ role: "user", content: "หัวข้อที่คุยก่อนหน้า" }, { role: "assistant", content: "บริบทจากคำตอบก่อนหน้า" }], message: "แล้วคนอื่นล่ะ", model: remembered, executeSql: async () => success });
remembered.assertComplete();

let failedExecutions = 0;
const bounded = new ScriptedModel([
  ...Array.from({ length: 4 }, (_, index) => [functionCall("execute_scoped_sql", { sql: "SELECT missing FROM hr_attendance" }, { callId: `retry-${index}` })]),
  [assistantMessage(JSON.stringify(output))],
]);
await assert.rejects(runSharedAgent({ ...context, message: "สรุปการมาทำงาน", model: bounded, executeSql: async () => { failedExecutions++; return failure; } }), (error) => error instanceof AiRuntimeError && error.code === "query_failed");
assert.equal(failedExecutions, 3); bounded.assertComplete();

// A schema-valid fabricated count must never reach persistence or the caller.
const fabricated = structuredClone(output); fabricated.answer = "พบ 999 รายการ"; fabricated.report.metrics[0].value = 999;
const unsafe = new ScriptedModel([
  [functionCall("execute_scoped_sql", { sql: "SELECT count(*) AS recorded FROM hr_attendance" }, { callId: "valid-query" })],
  [assistantMessage(JSON.stringify(fabricated))],
]);
await assert.rejects(runSharedAgent({ ...context, message: "สรุปการมาทำงาน", model: unsafe, executeSql: async () => success }), (error) => error instanceof AiRuntimeError && error.code === "ungrounded_output");
unsafe.assertComplete();

const swapped = structuredClone(output);
swapped.answer = "10 late arrivals";
swapped.report.summary = "2 late arrivals";
swapped.report.metrics = [{ label: "late", value: 2, unit: "records", context: "" }];
swapped.report.table = { title: "Source records", columns: ["late", "scheduled"], rows: [["2", "10"]] };
const swappedModel = new ScriptedModel([
  [functionCall("execute_scoped_sql", { sql: "SELECT count(*) AS late FROM hr_attendance" }, { callId: "semantic" })],
  [assistantMessage(JSON.stringify(swapped))],
]);
await assert.rejects(runSharedAgent({ ...context, message: "สรุปการมาทำงาน", model: swappedModel,
  executeSql: async () => ({ ...success, rows: [{ late: 2, scheduled: 10 }] }) }),
  (error) => error instanceof AiRuntimeError && error.code === "ungrounded_output");

const inventedPerson = structuredClone(output); inventedPerson.answer = "John Doe has 2 records.";
const unknownPerson = new ScriptedModel([
  [functionCall("execute_scoped_sql", { sql: "SELECT count(*) AS recorded FROM hr_attendance" }, { callId: "source" })],
  [assistantMessage(JSON.stringify(inventedPerson))],
]);
await assert.rejects(runSharedAgent({ ...context, message: "สรุปการมาทำงาน", model: unknownPerson, executeSql: async () => success }), (error) => error instanceof AiRuntimeError && error.code === "ungrounded_output");

const help = { answer: "I can summarize Attendance Records and Leave Requests within your permissions.", report: { title: "Assistant Capabilities", summary: "Ask about attendance, leave or overtime.", periodLabel: "", metrics: [], insights: [], charts: [], table: { title: "", columns: [], rows: [] }, sources: [{ label: "EC AIHR", detail: "Asia/Bangkok" }] } };
const helpful = new ScriptedModel([[assistantMessage(JSON.stringify(help))]]);
const helpResult = await runSharedAgent({ ...context, message: "What can you do?", model: helpful, executeSql: async () => { throw new Error("Capability guidance needs no HR query"); } });
assert.equal(helpResult.response, help.answer); helpful.assertComplete();

let cappedExecutions = 0;
const endless = new ScriptedModel(Array.from({ length: 7 }, (_, index) => [functionCall("execute_scoped_sql", { sql: "SELECT missing FROM hr_attendance" }, { callId: `endless-${index}` })]));
await assert.rejects(runSharedAgent({ ...context, message: "สรุปการมาทำงาน", model: endless, executeSql: async () => { cappedExecutions++; return failure; } }));
assert.equal(cappedExecutions, 3); assert.equal(endless.calls.length, 6);

const abort = new AbortController(); abort.abort();
await assert.rejects(runSharedAgent({ ...context, message: "สรุปการมาทำงาน", model: new ScriptedModel([]), signal: abort.signal, executeSql: async () => { throw new Error("An aborted run must not execute SQL"); } }));
console.log("AI Agents SDK retry, grounding, staged history and cancellation checks passed.");
