import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { DASHBOARD_SESSION_COOKIE } from "@/lib/dashboard-auth-config";
import { dashboardAccessForEmployee } from "@/lib/dashboard-access";
import { getEmployeeByLineId } from "@/lib/data";
import { getLineWebLoginConfig, LINE_OAUTH_COOKIE, safeDashboardNext } from "@/lib/line-web-login";
import { verifySignedSession } from "@/lib/signed-session";
import { verifyLineIdToken } from "@/lib/line-id-token";
import { createLiffSession } from "@/lib/liff-session";
import { createLineDashboardSession } from "@/lib/dashboard-login-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function equalText(left: string, right: string) {
  const a = Buffer.from(left); const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  const config = getLineWebLoginConfig();
  const origin = config?.appOrigin || new URL(request.url).origin;
  const fail = (error: string) => {
    const response = NextResponse.redirect(new URL(`/login?error=${error}`, origin));
    response.headers.set("Cache-Control", "private, no-store");
    response.cookies.set(LINE_OAUTH_COOKIE, "", { path: "/api/auth/line", maxAge: 0 });
    return response;
  };
  if (!config) return fail("line_config");
  const store = await cookies();
  const pending = await verifySignedSession(store.get(LINE_OAUTH_COOKIE)?.value, config.sessionSecret, "line-login");
  const url = new URL(request.url);
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  if (!pending || !state || !equalText(pending.sub, state) || !code || code.length > 2048 || url.searchParams.has("error")) return fail("line_login");
  // Consume the browser flow before any provider request. A replay must start a new login.
  store.set(LINE_OAUTH_COOKIE, "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/auth/line", maxAge: 0 });
  try {
    const tokenResponse = await fetch("https://api.line.me/oauth2/v2.1/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: config.callbackUrl,
        client_id: config.channelId, client_secret: config.channelSecret, code_verifier: pending.codeVerifier! }),
      cache: "no-store", signal: AbortSignal.timeout(10_000),
    });
    if (!tokenResponse.ok) return fail("line_login");
    const token = await tokenResponse.json();
    if (typeof token.id_token !== "string") return fail("line_login");
    const verified = await verifyLineIdToken(token.id_token, config.channelId, pending.nonce!);
    if (!verified) return fail("line_login");
    const employee = await getEmployeeByLineId(verified.profile.userId);
    const access = employee ? await dashboardAccessForEmployee(employee) : null;
    if (!employee || !access) return fail("access");
    const liffSession = await createLiffSession(verified.profile);
    const session = await createLineDashboardSession(employee.id, employee.org_id, liffSession.expiresAt, config.sessionSecret);
    const response = NextResponse.redirect(new URL(safeDashboardNext(pending.nextPath), origin));
    response.headers.set("Cache-Control", "private, no-store");
    response.cookies.set(DASHBOARD_SESSION_COOKIE, session.token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: session.maxAge });
    response.cookies.set(LINE_OAUTH_COOKIE, "", { path: "/api/auth/line", maxAge: 0 });
    return response;
  } catch {
    console.error("[LINE web login] Authentication could not be completed.");
    return fail("line_login");
  }
}
