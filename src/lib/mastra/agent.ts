import "server-only";
import { runSharedAgent, type SharedAgentResult } from "@/lib/ai/runtime";
import type { AgentIdentity } from "@/lib/ai/identity";
import type { ChatMessage } from "@/lib/ai/chat-store";

export type AgentResult = SharedAgentResult;

/** Compatibility entry point; identity always comes from server authentication. */
export function runAgent(message: string, context: {
  identity: AgentIdentity;
  sessionId: string;
  history: ChatMessage[];
  signal?: AbortSignal;
}): Promise<AgentResult> {
  return runSharedAgent({ message, ...context });
}
