import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { createSignedSession } from "@/lib/signed-session";
import { getLineWebLoginConfig, LINE_OAUTH_COOKIE, LINE_OAUTH_MAX_AGE_SECONDS, safeDashboardNext } from "@/lib/line-web-login";
import { publicRequestOrigin } from "@/lib/request-origin";
import { getDashboardAccess, dashboardAccessForEmployee } from "@/lib/dashboard-access";
import { getEmployeeByLineId } from "@/lib/data";
import { readLiffSession } from "@/lib/liff-session";
import { createLineDashboardSession } from "@/lib/dashboard-login-session";
import { DASHBOARD_SESSION_COOKIE } from "@/lib/dashboard-auth-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const config = getLineWebLoginConfig();
  if (!config) return NextResponse.redirect(new URL("/login?error=line_config", request.url));
  if (publicRequestOrigin(request) !== config.appOrigin) {
    const canonical = new URL("/api/auth/line/login", config.appOrigin);
    canonical.searchParams.set("next", safeDashboardNext(new URL(request.url).searchParams.get("next")));
    return NextResponse.redirect(canonical);
  }
  const destination = safeDashboardNext(new URL(request.url).searchParams.get("next"));
  const existingAccess = await getDashboardAccess();
  if (existingAccess && existingAccess.source !== "demo") {
    const response = NextResponse.redirect(new URL(destination, config.appOrigin));
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
  try {
    const liffSession = await readLiffSession();
    if (liffSession && !liffSession.demoMode) {
      const employee = await getEmployeeByLineId(liffSession.profile.userId);
      if (employee && await dashboardAccessForEmployee(employee)) {
        const session = await createLineDashboardSession(employee.id, employee.org_id, liffSession.expiresAt, config.sessionSecret);
        const response = NextResponse.redirect(new URL(destination, config.appOrigin));
        response.headers.set("Cache-Control", "private, no-store");
        response.cookies.set(DASHBOARD_SESSION_COOKIE, session.token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: session.maxAge });
        return response;
      }
    }
  } catch {
    // A lost Redis session must not be silently replaced with a long-lived
    // stateless login while its revocation state is unavailable.
    return NextResponse.redirect(new URL("/login?error=session_store", config.appOrigin));
  }
  const state = randomBytes(24).toString("hex");
  const nonce = randomBytes(24).toString("hex");
  const codeVerifier = randomBytes(32).toString("base64url");
  const nextPath = safeDashboardNext(new URL(request.url).searchParams.get("next"));
  const cookie = await createSignedSession({
    sub: state, purpose: "line-login", role: "oauth", nonce, codeVerifier, nextPath,
    expiresInSeconds: LINE_OAUTH_MAX_AGE_SECONDS,
  }, config.sessionSecret);
  const authorize = new URL("https://access.line.me/oauth2/v2.1/authorize");
  authorize.search = new URLSearchParams({
    response_type: "code", client_id: config.channelId, redirect_uri: config.callbackUrl,
    state, nonce, scope: "openid profile", code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(codeVerifier).digest("base64url"),
  }).toString();
  const response = NextResponse.redirect(authorize);
  response.headers.set("Cache-Control", "private, no-store");
  response.cookies.set(LINE_OAUTH_COOKIE, cookie, {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax",
    path: "/api/auth/line", maxAge: LINE_OAUTH_MAX_AGE_SECONDS,
  });
  return response;
}
