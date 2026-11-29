import "server-only";

import { getOrganization, isDemoMode } from "@/lib/data";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { Organization } from "@/lib/types";

export type AiPlanCode = "starter" | "growth" | "scale";
export type AiCreditFeature =
  | "dashboard_assistant"
  | "liff_assistant"
  | "line_assistant"
  | "workforce_report";

export interface AiCreditResult {
  allowed: boolean;
  enforced: boolean;
  planCode: AiPlanCode;
  creditLimit: number | null;
  usedCredits: number;
  remainingCredits: number | null;
  periodEnd: string;
}

interface DemoCreditBucket {
  usedCredits: number;
  idempotencyKeys: Set<string>;
}

interface AiCreditRpcRow {
  allowed: boolean;
  plan_code: AiPlanCode;
  credit_limit: number | string | null;
  used_credits: number | string;
  remaining_credits: number | string | null;
  period_end: string;
}

const globalAiCredits = globalThis as typeof globalThis & {
  __ecAiHrCreditBuckets?: Map<string, DemoCreditBucket>;
};

const demoBuckets =
  globalAiCredits.__ecAiHrCreditBuckets ?? new Map<string, DemoCreditBucket>();
globalAiCredits.__ecAiHrCreditBuckets = demoBuckets;

function enforcementEnabled(): boolean {
  return process.env.AI_CREDITS_ENFORCED?.trim().toLowerCase() === "true";
}

/** Credits a free-trial organization gets once for its whole trial; they never reset. */
export const TRIAL_AI_CREDITS = 20;
const TRIAL_FALLBACK_DAYS = 30;

function bangkokDay(value: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Asia/Bangkok",
  }).format(value);
}

/**
 * The credit period of an organization. Paid plans use the Bangkok calendar
 * month; a free trial uses one bucket from the day it started to the day it
 * ends, so used credits never come back during the trial.
 */
function periodFor(organization: Organization): { start: string; end: string } {
  if (organization.tier !== "free") return period();
  const started = new Date(organization.trial_started_at ?? organization.created_at ?? Date.now());
  const ends = organization.trial_ends_at
    ? new Date(organization.trial_ends_at)
    : new Date(started.getTime() + TRIAL_FALLBACK_DAYS * 86_400_000);
  const start = bangkokDay(started);
  let end = bangkokDay(ends);
  if (end <= start) end = bangkokDay(new Date(started.getTime() + 86_400_000));
  return { start, end };
}

function period(): { start: string; end: string } {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Asia/Bangkok",
    year: "numeric",
  });
  const parts = Object.fromEntries(
    formatter
      .formatToParts(new Date())
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  const year = Number(parts.year);
  const month = Number(parts.month);
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const nextMonth = new Date(Date.UTC(year, month, 1));
  const end = `${nextMonth.getUTCFullYear()}-${String(nextMonth.getUTCMonth() + 1).padStart(2, "0")}-01`;
  return { start, end };
}

function planForOrganization(organization: Organization): {
  code: AiPlanCode;
  limit: number | null;
} {
  if (organization.tier === "enterprise") return { code: "scale", limit: null };
  if (organization.tier === "pro") return { code: "growth", limit: 1200 };
  if (organization.tier === "free") return { code: "starter", limit: TRIAL_AI_CREDITS };
  return { code: "starter", limit: 200 };
}

function numberOrNull(value: number | string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function consumeDemoCredits(input: {
  orgId: string;
  credits: number;
  idempotencyKey: string;
}): Promise<AiCreditResult> {
  const organization = await getOrganization(input.orgId);
  const plan = planForOrganization(organization);
  const currentPeriod = periodFor(organization);
  const bucketKey = `${input.orgId}:${currentPeriod.start}`;
  const bucket = demoBuckets.get(bucketKey) ?? {
    usedCredits: 0,
    idempotencyKeys: new Set<string>(),
  };

  if (!bucket.idempotencyKeys.has(input.idempotencyKey)) {
    if (plan.limit !== null && bucket.usedCredits + input.credits > plan.limit) {
      return {
        allowed: false,
        enforced: true,
        planCode: plan.code,
        creditLimit: plan.limit,
        usedCredits: bucket.usedCredits,
        remainingCredits: Math.max(0, plan.limit - bucket.usedCredits),
        periodEnd: currentPeriod.end,
      };
    }
    bucket.usedCredits += input.credits;
    bucket.idempotencyKeys.add(input.idempotencyKey);
    demoBuckets.set(bucketKey, bucket);
  }

  return {
    allowed: true,
    enforced: true,
    planCode: plan.code,
    creditLimit: plan.limit,
    usedCredits: bucket.usedCredits,
    remainingCredits:
      plan.limit === null ? null : Math.max(0, plan.limit - bucket.usedCredits),
    periodEnd: currentPeriod.end,
  };
}

export class AiCreditServiceUnavailableError extends Error {
  constructor(message = "AI credit service is unavailable") {
    super(message);
    this.name = "AiCreditServiceUnavailableError";
  }
}

export async function consumeAiCredits(input: {
  orgId: string;
  credits: number;
  feature: AiCreditFeature;
  idempotencyKey: string;
  actorEmployeeId?: string | null;
}): Promise<AiCreditResult> {
  const credits = Math.floor(input.credits);
  if (!Number.isFinite(credits) || credits < 1 || credits > 1000) {
    throw new Error("AI credits must be an integer between 1 and 1000.");
  }

  if (!enforcementEnabled()) {
    const organization = await getOrganization(input.orgId);
    const plan = planForOrganization(organization);
    return {
      allowed: true,
      enforced: false,
      planCode: plan.code,
      creditLimit: null,
      usedCredits: 0,
      remainingCredits: null,
      periodEnd: periodFor(organization).end,
    };
  }

  if (isDemoMode()) {
    return consumeDemoCredits({
      orgId: input.orgId,
      credits,
      idempotencyKey: input.idempotencyKey,
    });
  }

  const { data, error } = await supabaseAdmin().rpc("consume_ai_credits", {
    p_org_id: input.orgId,
    p_credits: credits,
    p_feature: input.feature,
    p_idempotency_key: input.idempotencyKey.slice(0, 160),
    p_actor_employee_id: input.actorEmployeeId ?? null,
  });
  if (error) {
    console.error("[ai-credits] consume_ai_credits failed", error.message);
    throw new AiCreditServiceUnavailableError();
  }

  const row = (Array.isArray(data) ? data[0] : data) as AiCreditRpcRow | null;
  if (!row || typeof row.allowed !== "boolean") {
    throw new AiCreditServiceUnavailableError("AI credit service returned an invalid response");
  }

  return {
    allowed: row.allowed,
    enforced: true,
    planCode: row.plan_code,
    creditLimit: numberOrNull(row.credit_limit),
    usedCredits: Number(row.used_credits) || 0,
    remainingCredits: numberOrNull(row.remaining_credits),
    periodEnd: row.period_end,
  };
}

export function aiCreditHeaders(result: AiCreditResult): Record<string, string> {
  return {
    "X-AI-Credit-Enforced": String(result.enforced),
    "X-AI-Credit-Limit": result.creditLimit === null ? "unlimited" : String(result.creditLimit),
    "X-AI-Credit-Remaining":
      result.remainingCredits === null ? "unlimited" : String(result.remainingCredits),
    "X-AI-Credit-Reset": result.periodEnd,
    "X-AI-Plan": result.planCode,
  };
}
