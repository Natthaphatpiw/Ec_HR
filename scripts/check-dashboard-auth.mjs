import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createSignedSession, verifySignedSession } from "../src/lib/signed-session.ts";
import { safeDashboardNext } from "../src/lib/dashboard-login-path.ts";
import { isSameOriginRequest, publicRequestOrigin } from "../src/lib/request-origin.ts";

const secret = randomBytes(32).toString("hex");
const member = { sub: "33333333-3333-3333-3333-333333333302", orgId: "11111111-1111-1111-1111-111111111111", purpose: "dashboard", role: "member", expiresInSeconds: 60 };
const token = await createSignedSession(member, secret);
assert.equal((await verifySignedSession(token, secret, "dashboard"))?.orgId, member.orgId);
assert.equal(await verifySignedSession(token, randomBytes(32).toString("hex"), "dashboard"), null);
assert.equal(await verifySignedSession(token, secret, "liff"), null);
const [payload, signature] = token.split(".");
const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url")), orgId: "99999999-9999-9999-9999-999999999999" })).toString("base64url");
assert.equal(await verifySignedSession(`${tampered}.${signature}`, secret, "dashboard"), null);
for (const change of [{ orgId: "not-a-tenant" }, { sub: "EMP001" }, { role: "liff" }, { expiresInSeconds: -1 }]) {
  assert.equal(await verifySignedSession(await createSignedSession({ ...member, ...change }, secret), secret, "dashboard"), null);
}
const oauth = await createSignedSession({ sub: "test-state", purpose: "line-login", role: "oauth", nonce: randomBytes(24).toString("hex"), codeVerifier: randomBytes(32).toString("base64url"), nextPath: "/dashboard", expiresInSeconds: 60 }, secret);
assert.equal((await verifySignedSession(oauth, secret, "line-login"))?.role, "oauth");
assert.equal(await verifySignedSession(oauth, secret, "dashboard"), null);
assert.equal(await verifySignedSession(await createSignedSession({ sub: "missing-nonce", purpose: "line-login", role: "oauth", expiresInSeconds: 60 }, secret), secret, "line-login"), null);
assert.equal(safeDashboardNext("/dashboard/attendance?date=2026-10-08"), "/dashboard/attendance?date=2026-10-08");
for (const next of ["https://example.com", "//example.com", "/dashboard/../../login", "/dashboardevil", "/dashboard/%2e%2e/login", "/dashboard\\..\\login", null]) assert.equal(safeDashboardNext(next), "/dashboard");
const proxied = new Request("http://localhost:3100/api/ai/session", { headers: { host: "127.0.0.1:3100", origin: "http://127.0.0.1:3100" } });
assert.equal(publicRequestOrigin(proxied), "http://127.0.0.1:3100");
assert.equal(isSameOriginRequest(proxied), true);
assert.equal(isSameOriginRequest(new Request(proxied.url, { headers: { host: "127.0.0.1:3100", origin: "https://untrusted.invalid" } })), false);
console.log("Dashboard authentication and redirect checks passed.");
