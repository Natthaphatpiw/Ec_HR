import "server-only";

import { cookies } from "next/headers";
import {
  DASHBOARD_SESSION_COOKIE,
  getDashboardAuthState,
  getDashboardSessionSecret,
} from "@/lib/dashboard-auth-config";
import { verifySignedSession, type SignedSessionPayload } from "@/lib/signed-session";
import { getLiffSessionBinding } from "@/lib/dashboard-login-session";
import { readLiffSession } from "@/lib/liff-session";

export async function getDashboardSession(): Promise<SignedSessionPayload | null> {
  const secret = getDashboardSessionSecret();
  if (!secret) return null;
  const cookieStore = await cookies();
  const session = await verifySignedSession(cookieStore.get(DASHBOARD_SESSION_COOKIE)?.value, secret, "dashboard");
  if (session?.role === "member") {
    if (session.loginSessionId) {
      try {
        if (session.loginSessionId !== await getLiffSessionBinding() || !(await readLiffSession())) return null;
      } catch { return null; }
    }
    return session;
  }
  const auth = getDashboardAuthState();
  return session?.role === "owner" && auth.status === "enabled" && session.sub === auth.username ? session : null;
}

export async function getDashboardOwnerSession(): Promise<SignedSessionPayload | null> {
  const session = await getDashboardSession();
  return session?.role === "owner" ? session : null;
}

export async function isDashboardOwnerAuthorized(): Promise<boolean> {
  const auth = getDashboardAuthState();
  if (auth.status === "disabled") return true;
  if (auth.status === "misconfigured") return false;
  return Boolean(await getDashboardOwnerSession());
}
