import { tool } from "@openai/agents";
import { z } from "zod";
import { AI_MAX_SQL_EXECUTIONS } from "./config";
import type { AgentIdentity } from "./identity";
import { executeScopedSql } from "./sql-executor";
import type { WorkforceSqlEvidence } from "@/lib/workforce-assistant/guardrails";

export type AgentProgress = "querying" | "repairing" | "answering";
export type SqlExecutor = typeof executeScopedSql;

export function createScopedQueryTool(input: {
  identity: AgentIdentity;
  signal: AbortSignal;
  execute?: SqlExecutor;
  onProgress?: (status: AgentProgress) => void;
}) {
  const evidence: WorkforceSqlEvidence[] = [];
  let attempts = 0;
  let unresolvedFailure = false;
  const queryTool = tool({
    name: "execute_scoped_sql",
    description: "Execute one read-only PostgreSQL SELECT against the authorized HR relations. The server enforces tenant, team and payroll permissions. Repair returned query errors within the remaining attempts. Never claim failed queries succeeded.",
    parameters: z.object({ sql: z.string().min(1).max(12_000) }),
    errorFunction: () => JSON.stringify({ ok: false, error: { code: "invalid_sql", message: "Provide one valid SELECT in the sql field." } }),
    async execute({ sql }) {
      input.signal.throwIfAborted();
      if (attempts >= AI_MAX_SQL_EXECUTIONS) {
        unresolvedFailure = true;
        return JSON.stringify({ ok: false, error: { code: "retry_limit_reached", message: "Query attempt limit reached. Stop and explain that the data could not be verified." }, remainingAttempts: 0 });
      }
      input.onProgress?.(attempts === 0 ? "querying" : "repairing");
      attempts += 1;
      const result = await (input.execute ?? executeScopedSql)(input.identity, sql, input.signal);
      unresolvedFailure = !result.ok;
      if (result.ok) evidence.push({ rows: result.rows, rowCount: result.rowCount, truncated: result.truncated, source: result.source });
      return JSON.stringify({ ...result, remainingAttempts: AI_MAX_SQL_EXECUTIONS - attempts });
    },
  });
  return { queryTool, evidence, get attempts() { return attempts; }, get unresolvedFailure() { return unresolvedFailure; } };
}
