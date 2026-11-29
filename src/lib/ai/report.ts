import "server-only";
import { aiModel } from "./config";
import type { AgentIdentity } from "./identity";
import { resolveAgentDataScope } from "./scope";
import { createWorkforceReportToken } from "@/lib/workforce-assistant/report-token";
import type { SharedAgentResult } from "./runtime";

export async function scopedReportUrl(identity: AgentIdentity, result: SharedAgentResult): Promise<string | null> {
  if (result.source !== "openai") return null;
  const scope = await resolveAgentDataScope(identity);
  const token = createWorkforceReportToken({
    orgId: identity.orgId, actorKey: identity.actorKey, scopeFingerprint: scope.fingerprint,
    responseId: result.responseId, model: aiModel(), source: result.source,
    answer: result.response, report: result.output.report, createdAt: new Date().toISOString(),
  });
  return `/dashboard/ai-reports/${encodeURIComponent(token)}`;
}
