import assert from "node:assert/strict";
import { createHash, randomBytes, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

// Exercise actual route, binding and signing code with synthetic cookies.
// Authorization/database/Redis boundaries are mocked; no real network runs.
const require = createRequire(import.meta.url);
const secret = randomBytes(32).toString("hex");
const APP_ORIGIN = "https://app.invalid";
const EMPLOYEE_ID = "33333333-3333-3333-3333-333333333302";
const ORG_ID = "11111111-1111-1111-1111-111111111111";
const LINE_USER_ID = `U${"a".repeat(32)}`;
const env = {
  NODE_ENV: "production", DEMO_MODE: "false",
  DASHBOARD_SESSION_SECRET: secret,
  DASHBOARD_AUTH_USERNAME: "synthetic-owner",
  DASHBOARD_AUTH_PASSWORD: "synthetic-only-password",
  LINE_LOGIN_CHANNEL_ID: "1000000000",
  LINE_LOGIN_CHANNEL_SECRET: "synthetic-only-channel-secret",
  NEXT_PUBLIC_APP_URL: APP_ORIGIN,
  LINE_WEB_LOGIN_REDIRECT_URI: `${APP_ORIGIN}/api/auth/line/callback`,
};

function loadModule(path, modules = {}, overrides = {}) {
  const filename = fileURLToPath(new URL(path, import.meta.url));
  const source = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const context = vm.createContext({
    exports: {}, process: { env }, Buffer, URL, URLSearchParams, Request, Response,
    Headers, AbortSignal, TextEncoder, TextDecoder, btoa, atob, crypto: webcrypto,
    console: { error() {} },
    require(name) {
      if (name === "server-only") return {};
      if (name === "node:crypto") return require(name);
      assert.ok(Object.hasOwn(modules, name), `Unexpected dependency ${name}`);
      return modules[name];
    },
    ...overrides,
  });
  vm.runInContext(source, context, { filename });
  return context.exports;
}

const signed = loadModule("../src/lib/signed-session.ts");
const config = loadModule("../src/lib/dashboard-auth-config.ts");
const safeNext = loadModule("../src/lib/dashboard-login-path.ts");
const origins = loadModule("../src/lib/request-origin.ts");
const webConfig = loadModule("../src/lib/line-web-login.ts", {
  "@/lib/dashboard-auth-config": config,
  "@/lib/dashboard-login-path": safeNext,
});

function fixture(options = {}) {
  const jar = new Map();
  const calls = { freshAccess: 0, readLiff: 0, employee: 0, employeeAccess: 0, network: 0 };
  const state = {
    existingAccess: null,
    liffSession: null,
    storeError: false,
    employee: { id: EMPLOYEE_ID, org_id: ORG_ID, account_status: "active", role: "supervisor" },
    authorized: true,
    ...options,
  };
  const cookieStore = {
    get(name) { return jar.has(name) ? { value: jar.get(name) } : undefined; },
    set(name, value) { if (value) jar.set(name, value); else jar.delete(name); },
    delete(name) { jar.delete(name); },
  };
  const liff = {
    LIFF_SESSION_COOKIE: "liff_user_id",
    async readLiffSession() {
      calls.readLiff++;
      if (state.storeError) throw new Error("Synthetic Redis unavailable");
      return state.liffSession;
    },
    async createLiffSession() { throw new Error("Unexpected provider login in callback-rejection test"); },
  };
  const binding = loadModule("../src/lib/dashboard-login-session.ts", {
    "next/headers": { cookies: async () => cookieStore },
    "@/lib/liff-session": liff,
    "@/lib/signed-session": signed,
  });
  const dashboard = loadModule("../src/lib/dashboard-session.ts", {
    "next/headers": { cookies: async () => cookieStore },
    "@/lib/dashboard-auth-config": config,
    "@/lib/signed-session": signed,
    "@/lib/dashboard-login-session": binding,
    "@/lib/liff-session": liff,
  });
  const access = {
    async getDashboardAccess() { calls.freshAccess++; return state.existingAccess; },
    async dashboardAccessForEmployee(employee) {
      calls.employeeAccess++;
      return employee.account_status === "active" && state.authorized ? { source: "line", actor: employee, orgId: employee.org_id } : null;
    },
  };
  const data = {
    async getEmployeeByLineId(userId) {
      calls.employee++;
      assert.equal(userId, LINE_USER_ID);
      return state.employee;
    },
  };
  const next = {
    NextResponse: {
      redirect(destination) {
        const response = new Response(null, { status: 307, headers: { Location: destination.toString() } });
        response.cookieWrites = [];
        response.cookies = { set(name, value, options) { response.cookieWrites.push({ name, value, options }); } };
        return response;
      },
    },
  };
  const modules = {
    "next/server": next,
    "next/headers": { cookies: async () => cookieStore },
    "@/lib/dashboard-auth-config": config,
    "@/lib/signed-session": signed,
    "@/lib/line-web-login": webConfig,
    "@/lib/request-origin": origins,
    "@/lib/dashboard-access": access,
    "@/lib/data": data,
    "@/lib/liff-session": liff,
    "@/lib/dashboard-login-session": binding,
    "@/lib/line-id-token": { async verifyLineIdToken() { throw new Error("Unexpected token verification"); } },
  };
  const fetch = async () => { calls.network++; throw new Error("No provider requests allowed in this test"); };
  const login = loadModule("../src/app/api/auth/line/login/route.ts", modules, { fetch });
  const callback = loadModule("../src/app/api/auth/line/callback/route.ts", modules, { fetch });
  return {
    jar, state, calls, binding, dashboard, callback,
    login: (nextPath = "/dashboard/attendance", origin = APP_ORIGIN) => login.GET(new Request(`${origin}/api/auth/line/login?next=${encodeURIComponent(nextPath)}`)),
  };
}

function sessionView() {
  return { profile: { userId: LINE_USER_ID, displayName: "Synthetic User" }, demoMode: false, storage: "redis", expiresAt: Math.floor(Date.now() / 1000) + 3600 };
}

function dashboardCookie(response) {
  return response.cookieWrites.find(({ name, value }) => name === config.DASHBOARD_SESSION_COOKIE && value);
}

async function assertOAuth(response) {
  const location = new URL(response.headers.get("location"));
  assert.equal(location.origin, "https://access.line.me");
  assert.equal(location.pathname, "/oauth2/v2.1/authorize");
  assert.equal(location.searchParams.get("client_id"), env.LINE_LOGIN_CHANNEL_ID);
  assert.equal(location.searchParams.get("redirect_uri"), env.LINE_WEB_LOGIN_REDIRECT_URI);
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  assert.equal(dashboardCookie(response), undefined);
  const flow = response.cookieWrites.find(({ name }) => name === webConfig.LINE_OAUTH_COOKIE);
  assert.ok(flow);
  assert.equal(flow.options.httpOnly, true);
  assert.equal(flow.options.secure, true);
  assert.equal(flow.options.sameSite, "lax");
  const pending = await signed.verifySignedSession(flow.value, secret, "line-login");
  assert.ok(pending);
  assert.equal(location.searchParams.get("state"), pending.sub);
  assert.equal(location.searchParams.get("nonce"), pending.nonce);
  assert.equal(location.searchParams.get("code_challenge"), createHash("sha256").update(pending.codeVerifier).digest("base64url"));
  return pending;
}

let scenarios = 0;
async function scenario(run) { await run(); scenarios++; }

for (const source of ["line", "legacy-owner"]) {
  await scenario(async () => {
    const f = fixture({ existingAccess: { source } });
    const response = await f.login("/dashboard/attendance?date=2026-11-09");
    assert.equal(response.headers.get("location"), `${APP_ORIGIN}/dashboard/attendance?date=2026-11-09`);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.cookieWrites.length, 0);
    assert.equal(f.calls.freshAccess, 1, "Existing sessions still require a fresh authorization decision");
    assert.equal(f.calls.readLiff, 0);
    assert.equal(f.calls.network, 0);
  });
}

await scenario(async () => {
  const f = fixture({ liffSession: sessionView() });
  f.jar.set("liff_user_id", "synthetic-verified-cookie");
  const response = await f.login();
  assert.equal(response.headers.get("location"), `${APP_ORIGIN}/dashboard/attendance`);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const cookie = dashboardCookie(response);
  assert.ok(cookie);
  assert.equal(cookie.options.httpOnly, true);
  assert.equal(cookie.options.secure, true);
  assert.equal(cookie.options.sameSite, "lax");
  assert.equal(cookie.options.path, "/");
  assert.ok(cookie.options.maxAge > 3590 && cookie.options.maxAge <= 3600);
  const payload = await signed.verifySignedSession(cookie.value, secret, "dashboard");
  assert.equal(payload.sub, EMPLOYEE_ID);
  assert.equal(payload.orgId, ORG_ID);
  assert.equal(payload.role, "member");
  assert.equal(payload.loginSessionId, createHash("sha256").update("synthetic-verified-cookie").digest("hex"));
  assert.equal(f.calls.employee, 1);
  assert.equal(f.calls.employeeAccess, 1);
  assert.equal(f.calls.network, 0);
  assert.equal(response.cookieWrites.some(({ name }) => name === webConfig.LINE_OAUTH_COOKIE), false);
});

for (const state of [
  { employee: { id: EMPLOYEE_ID, org_id: ORG_ID, account_status: "inactive", role: "supervisor" } },
  { employee: { id: EMPLOYEE_ID, org_id: ORG_ID, account_status: "active", role: "employee" }, authorized: false },
  { employee: null },
]) {
  await scenario(async () => {
    const f = fixture({ liffSession: sessionView(), ...state });
    f.jar.set("liff_user_id", "synthetic-verified-cookie");
    await assertOAuth(await f.login());
    assert.equal(f.calls.network, 0);
  });
}

await scenario(async () => {
  const f = fixture({ existingAccess: { source: "demo" }, liffSession: { ...sessionView(), demoMode: true } });
  await assertOAuth(await f.login());
  assert.equal(f.calls.employee, 0, "A demo identity cannot obtain a real employee dashboard session");
  assert.equal(f.calls.network, 0);
});

await scenario(async () => {
  const f = fixture({ storeError: true });
  const response = await f.login();
  assert.equal(response.headers.get("location"), `${APP_ORIGIN}/login?error=session_store`);
  assert.equal(response.cookieWrites.length, 0);
  assert.equal(f.calls.network, 0);
});

await scenario(async () => {
  const f = fixture();
  const response = await f.login("https://untrusted.invalid/");
  const pending = await assertOAuth(response);
  assert.equal(pending.nextPath, "/dashboard");
  assert.equal(f.calls.network, 0);
});

await scenario(async () => {
  const f = fixture();
  const response = await f.login("/dashboard/attendance", "https://alias.invalid");
  const location = new URL(response.headers.get("location"));
  assert.equal(location.origin, APP_ORIGIN);
  assert.equal(location.pathname, "/api/auth/line/login");
  assert.equal(location.searchParams.get("next"), "/dashboard/attendance");
  assert.equal(response.cookieWrites.length, 0);
  assert.equal(f.calls.freshAccess, 0);
  assert.equal(f.calls.readLiff, 0);
});

await scenario(async () => {
  const f = fixture({ liffSession: sessionView() });
  f.jar.set("liff_user_id", "synthetic-verified-cookie");
  const issued = await f.binding.createLineDashboardSession(EMPLOYEE_ID, ORG_ID, f.state.liffSession.expiresAt, secret);
  f.jar.set(config.DASHBOARD_SESSION_COOKIE, issued.token);
  assert.equal((await f.dashboard.getDashboardSession()).sub, EMPLOYEE_ID);
  assert.equal(f.calls.readLiff, 1);
  f.jar.set("liff_user_id", "synthetic-rotated-cookie-for-same-user");
  assert.equal(await f.dashboard.getDashboardSession(), null);
  assert.equal(f.calls.readLiff, 1, "A different cookie binding is denied before any Redis lookup");
  f.jar.delete("liff_user_id");
  assert.equal(await f.dashboard.getDashboardSession(), null);
});

for (const state of [{ liffSession: null }, { storeError: true }]) {
  await scenario(async () => {
    const f = fixture({ liffSession: sessionView(), ...state });
    f.jar.set("liff_user_id", "synthetic-verified-cookie");
    const issued = await f.binding.createLineDashboardSession(EMPLOYEE_ID, ORG_ID, Math.floor(Date.now() / 1000) + 3600, secret);
    f.jar.set(config.DASHBOARD_SESSION_COOKIE, issued.token);
    assert.equal(await f.dashboard.getDashboardSession(), null);
  });
}

await scenario(async () => {
  const f = fixture();
  await assert.rejects(f.binding.createLineDashboardSession(EMPLOYEE_ID, ORG_ID, Math.floor(Date.now() / 1000) + 3600, secret), /Verified app session is required/);
  f.jar.set("liff_user_id", "synthetic-verified-cookie");
  await assert.rejects(f.binding.createLineDashboardSession(EMPLOYEE_ID, ORG_ID, Math.floor(Date.now() / 1000) - 1, secret), /Verified app session expired/);
});

await scenario(async () => {
  const f = fixture({ storeError: true });
  const owner = await signed.createSignedSession({ sub: env.DASHBOARD_AUTH_USERNAME, purpose: "dashboard", role: "owner", expiresInSeconds: 3600 }, secret);
  f.jar.set(config.DASHBOARD_SESSION_COOKIE, owner);
  assert.equal((await f.dashboard.getDashboardOwnerSession()).role, "owner");
  assert.equal(await f.dashboard.isDashboardOwnerAuthorized(), true);
  assert.equal(f.calls.readLiff, 0, "Legacy owner login remains independent of a LINE app session");
  f.jar.set(config.DASHBOARD_SESSION_COOKIE, await signed.createSignedSession({ sub: "different-owner", purpose: "dashboard", role: "owner", expiresInSeconds: 3600 }, secret));
  assert.equal(await f.dashboard.getDashboardSession(), null);
});

await scenario(async () => {
  const f = fixture();
  const response = await f.callback.GET(new Request(`${APP_ORIGIN}/api/auth/line/callback?state=untrusted&code=synthetic`));
  assert.equal(response.headers.get("location"), `${APP_ORIGIN}/login?error=line_login`);
  assert.equal(dashboardCookie(response), undefined);
  assert.equal(f.calls.network, 0);
  const pending = await signed.createSignedSession({
    sub: "correct-state", purpose: "line-login", role: "oauth",
    nonce: randomBytes(24).toString("hex"), codeVerifier: randomBytes(32).toString("base64url"),
    nextPath: "/dashboard", expiresInSeconds: 600,
  }, secret);
  f.jar.set(webConfig.LINE_OAUTH_COOKIE, pending);
  const mismatch = await f.callback.GET(new Request(`${APP_ORIGIN}/api/auth/line/callback?state=wrong-state&code=synthetic`));
  assert.equal(mismatch.headers.get("location"), `${APP_ORIGIN}/login?error=line_login`);
  assert.equal(dashboardCookie(mismatch), undefined);
  assert.equal(f.calls.network, 0);
});

console.log(`LINE web session checks passed: ${scenarios} scenarios; actual signatures, cookie bindings and PKCE; provider/database/Redis mocked.`);
