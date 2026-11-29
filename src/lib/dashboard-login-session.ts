import "server-only";
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { LIFF_SESSION_COOKIE } from "@/lib/liff-session";
import { createSignedSession } from "@/lib/signed-session";

export async function getLiffSessionBinding(): Promise<string | null> {
  const token = (await cookies()).get(LIFF_SESSION_COOKIE)?.value;
  return token ? createHash("sha256").update(token).digest("hex") : null;
}

export async function createLineDashboardSession(employeeId: string, orgId: string, expiresAt: number, secret: string) {
  const loginSessionId = await getLiffSessionBinding();
  if (!loginSessionId) throw new Error("Verified app session is required");
  const maxAge = Math.floor(expiresAt - Date.now() / 1000);
  if (maxAge < 1) throw new Error("Verified app session expired");
  const token = await createSignedSession({ sub: employeeId, orgId, purpose: "dashboard", role: "member", loginSessionId, expiresInSeconds: maxAge }, secret);
  return { token, maxAge };
}
