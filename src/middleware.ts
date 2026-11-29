import { NextRequest, NextResponse } from "next/server";
import {
  DASHBOARD_SESSION_COOKIE,
  getDashboardAuthState,
  getDashboardSessionSecret,
} from "@/lib/dashboard-auth-config";
import { verifySignedSession } from "@/lib/signed-session";

export async function middleware(request: NextRequest) {
  const auth = getDashboardAuthState();
  if (auth.status === "disabled" && process.env.DEMO_MODE === "true" && process.env.NODE_ENV !== "production") return NextResponse.next();

  const secret = getDashboardSessionSecret();
  if (secret) {
    const session = await verifySignedSession(
      request.cookies.get(DASHBOARD_SESSION_COOKIE)?.value,
      secret,
      "dashboard",
    );
    if (session?.role === "member" || (session?.role === "owner" && auth.status === "enabled" && session.sub === auth.username)) return NextResponse.next();
  }

  const loginUrl = new URL("/login", request.url);
  loginUrl.searchParams.set("next", `${request.nextUrl.pathname}${request.nextUrl.search}`);
  if (!secret) loginUrl.searchParams.set("error", "config");
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ["/dashboard/:path*"],
};
