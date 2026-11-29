"use server";

import { regenerateReusableInvite } from "@/lib/data";
import { requireLiffActor } from "@/lib/liff-actor";

export interface RegenerateResult {
  ok: boolean;
  token?: string;
  message?: string;
}

/**
 * Revoke the current supervisor's active invite and mint a fresh one. Resolves
 * the caller from the LINE session cookie; only an active supervisor of an
 * organization in good standing can issue invites.
 */
export async function regenerateMyInvite(): Promise<RegenerateResult> {
  const actor = await requireLiffActor();
  if (!actor.ok) return { ok: false, message: actor.message };
  const me = actor.employee;
  if (!me.is_supervisor) return { ok: false, message: "เฉพาะหัวหน้างานเท่านั้น" };
  const invite = await regenerateReusableInvite(me.org_id, me.id);
  return { ok: true, token: invite.token };
}
