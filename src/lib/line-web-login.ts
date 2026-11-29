import "server-only";

import { getDashboardSessionSecret } from "@/lib/dashboard-auth-config";
export { safeDashboardNext } from "@/lib/dashboard-login-path";

export const LINE_OAUTH_COOKIE = "ec_aihr_line_oauth";
export const LINE_OAUTH_MAX_AGE_SECONDS = 10 * 60;

export function getLineWebLoginConfig() {
  const channelId = process.env.LINE_LOGIN_CHANNEL_ID?.trim();
  const channelSecret = process.env.LINE_LOGIN_CHANNEL_SECRET?.trim();
  const sessionSecret = getDashboardSessionSecret();
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || (process.env.NODE_ENV !== "production" ? "http://localhost:3000" : "");
  const callback = process.env.LINE_WEB_LOGIN_REDIRECT_URI?.trim() || (appUrl ? `${appUrl.replace(/\/$/, "")}/api/auth/line/callback` : "");
  if (!channelId || !channelSecret || !sessionSecret || !callback) return null;
  try {
    const url = new URL(callback);
    if (url.pathname !== "/api/auth/line/callback" || url.search || url.hash || url.username || url.password) return null;
    if (url.protocol !== "https:" && !(process.env.NODE_ENV !== "production" && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) return null;
    return { channelId, channelSecret, sessionSecret, callbackUrl: url.toString(), appOrigin: url.origin };
  } catch { return null; }
}

export function isLineWebLoginConfigured(): boolean { return Boolean(getLineWebLoginConfig()); }
