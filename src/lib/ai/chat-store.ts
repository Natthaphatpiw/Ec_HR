import "server-only";

import { randomUUID } from "crypto";
import { AIDataRpcError, callAIDataRpc, isDemoMode } from "@/lib/data";
import { AI_CHAT_SESSIONS, AI_CHAT_TURNS } from "@/lib/demo-data";
import type { DemoAIChatSession } from "@/lib/types";
import type { AgentIdentity } from "./identity";
import { resolveAgentDataScope } from "./scope";

export interface ChatSession {
  id: string;
  createdAt: string;
  lastActivityAt: string;
  expiresAt: string;
  idleExpiresAt: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  reportUrl?: string | null;
  source?: string | null;
  toolsUsed?: string[] | null;
}

export interface ChatTurnLease {
  session: ChatSession;
  turnId: string;
  leaseToken: string;
  requestId: string;
}

export type BeginChatTurnResult =
  | (ChatTurnLease & { status: "acquired"; history: ChatMessage[] })
  | { status: "busy"; session: ChatSession; history: ChatMessage[] }
  | { status: "duplicate"; session: ChatSession; history: ChatMessage[]; cachedAnswer: string; cachedMetadata?: Record<string, unknown> };

export interface CompleteChatTurnInput {
  answer: string;
  metadata?: Record<string, unknown>;
  report?: unknown;
  responseId?: string;
  toolsUsed?: string[];
  source?: string;
  channel?: string;
}

export class ChatStoreUnavailableError extends Error {
  readonly code = "chat_storage_unavailable";
  constructor() {
    super("Chat storage is unavailable. Apply the v9 session migration before using the assistant.");
    this.name = "ChatStoreUnavailableError";
  }
}

export class ChatRequestConflictError extends Error {
  readonly status = 409;
  readonly code = "chat_request_conflict";
  constructor() { super("This request identifier was already used for a different message."); this.name = "ChatRequestConflictError"; }
}

function configInteger(name: string, fallback: number, minimum: number, maximum: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= minimum ? Math.min(value, maximum) : fallback;
}

function config() {
  return {
    idleSeconds: configInteger("AI_CHAT_IDLE_TTL_SECONDS", 28_800, 60, 604_800),
    maxAgeSeconds: configInteger("AI_CHAT_MAX_AGE_SECONDS", 604_800, 3_600, 2_592_000),
    leaseSeconds: 180,
  };
}

function argumentsFor(identity: AgentIdentity) {
  const options = config();
  return { p_org_id: identity.orgId, p_actor_employee_id: identity.actorEmployeeId,
    p_actor_kind: identity.actorKind, p_scope: identity.scope, p_can_view_payroll: identity.canViewPayroll,
    p_idle_seconds: options.idleSeconds, p_max_age_seconds: options.maxAgeSeconds };
}

function history(sessionId: string): ChatMessage[] {
  return AI_CHAT_TURNS.filter((turn) => turn.sessionId === sessionId && turn.status === "completed")
    .slice(-10).flatMap((turn): ChatMessage[] => [{ role: "user", content: turn.userMessage }, { role: "assistant", content: turn.answer ?? "",
      ...(typeof turn.metadata.reportUrl === "string" ? { reportUrl: turn.metadata.reportUrl } : {}),
      ...(typeof turn.metadata.source === "string" ? { source: turn.metadata.source } : {}),
      ...(Array.isArray(turn.metadata.toolsUsed) ? { toolsUsed: turn.metadata.toolsUsed.filter((item): item is string => typeof item === "string") } : {}) }]);
}

async function demoSession(identity: AgentIdentity, reset = false): Promise<DemoAIChatSession> {
  const scope = await resolveAgentDataScope(identity);
  const now = Date.now();
  let current = AI_CHAT_SESSIONS.find((row) => row.actorKey === scope.actorKey && row.status === "active");
  if (current && (reset || current.orgId !== identity.orgId || current.fingerprint !== scope.fingerprint ||
    Date.parse(current.session.expiresAt) <= now || Date.parse(current.session.idleExpiresAt) <= now)) {
    current.status = reset ? "closed" : "expired";
    current.leaseToken = null; current.leaseTurnId = null; current.leaseExpiresAt = 0;
    AI_CHAT_TURNS.filter((turn) => turn.sessionId === current!.session.id && turn.status === "pending").forEach((turn) => { turn.status = "failed"; });
    current = undefined;
  }
  if (!current) {
    const options = config();
    const createdAt = new Date(now).toISOString();
    current = { session: { id: randomUUID(), createdAt, lastActivityAt: createdAt,
      expiresAt: new Date(now + options.maxAgeSeconds * 1_000).toISOString(),
      idleExpiresAt: new Date(now + Math.min(options.idleSeconds, options.maxAgeSeconds) * 1_000).toISOString() },
      actorKey: scope.actorKey, orgId: identity.orgId, fingerprint: scope.fingerprint, status: "active",
      leaseToken: null, leaseExpiresAt: 0, leaseTurnId: null };
    AI_CHAT_SESSIONS.push(current);
  }
  return current;
}

function activity(record: DemoAIChatSession): void {
  const now = Date.now();
  record.session.lastActivityAt = new Date(now).toISOString();
  record.session.idleExpiresAt = new Date(Math.min(Date.parse(record.session.expiresAt), now + config().idleSeconds * 1_000)).toISOString();
}

async function storage<T>(operation: () => Promise<T>): Promise<T> {
  if (process.env.NODE_ENV === "production" && isDemoMode()) throw new ChatStoreUnavailableError();
  try { return await operation(); }
  catch (error) {
    if (error instanceof AIDataRpcError && error.code === "22023") throw new ChatRequestConflictError();
    throw new ChatStoreUnavailableError();
  }
}

export async function getChatSession(identity: AgentIdentity): Promise<{ session: ChatSession; messages: ChatMessage[] }> {
  return storage(async () => {
    if (isDemoMode()) { const record = await demoSession(identity); return { session: { ...record.session }, messages: history(record.session.id) }; }
    return callAIDataRpc("ai_chat_get_session", { ...argumentsFor(identity), p_reset: false });
  });
}

export async function resetChatSession(identity: AgentIdentity): Promise<{ session: ChatSession; messages: [] }> {
  return storage(async () => {
    if (isDemoMode()) { const record = await demoSession(identity, true); return { session: { ...record.session }, messages: [] }; }
    return callAIDataRpc("ai_chat_get_session", { ...argumentsFor(identity), p_reset: true });
  });
}

export async function beginChatTurn(identity: AgentIdentity, input: { requestId: string; message: string }): Promise<BeginChatTurnResult> {
  if (!input.requestId.trim() || input.requestId.length > 128 || !input.message.trim() || input.message.length > 8_000) throw new Error("Invalid chat message or request identifier.");
  return storage(async () => {
    if (!isDemoMode()) return callAIDataRpc("ai_chat_begin_turn", { ...argumentsFor(identity), p_channel: identity.channel,
      p_request_id: input.requestId, p_message: input.message, p_lease_seconds: config().leaseSeconds });
    const record = await demoSession(identity);
    const completed = AI_CHAT_TURNS.find((turn) => turn.sessionId === record.session.id && turn.requestId === input.requestId);
    if (completed && completed.userMessage !== input.message) throw new AIDataRpcError("22023");
    if (completed?.status === "completed") return { status: "duplicate", session: { ...record.session }, history: history(record.session.id),
      cachedAnswer: completed.answer ?? "", cachedMetadata: completed.metadata };
    if (record.leaseToken && record.leaseExpiresAt > Date.now()) return { status: "busy", session: { ...record.session }, history: history(record.session.id) };
    if (record.leaseTurnId) { const previous = AI_CHAT_TURNS.find((turn) => turn.id === record.leaseTurnId); if (previous?.status === "pending") previous.status = "failed"; }
    const turn = completed ?? { id: randomUUID(), sessionId: record.session.id, requestId: input.requestId,
      userMessage: input.message, answer: null, metadata: {}, status: "pending" as const, createdAt: new Date().toISOString() };
    turn.status = "pending";
    if (!completed) AI_CHAT_TURNS.push(turn);
    record.leaseToken = randomUUID(); record.leaseTurnId = turn.id; record.leaseExpiresAt = Date.now() + config().leaseSeconds * 1_000;
    activity(record);
    return { status: "acquired", session: { ...record.session }, turnId: turn.id, leaseToken: record.leaseToken,
      requestId: input.requestId, history: history(record.session.id) };
  });
}

function completionMetadata(input: CompleteChatTurnInput): Record<string, unknown> {
  // Signed report URLs already encode the safe structured report. Avoid storing
  // it twice (and rejecting a valid answer at the metadata byte limit).
  const hasReportUrl = typeof input.metadata?.reportUrl === "string" && input.metadata.reportUrl.startsWith("/dashboard/ai-reports/");
  const result = { ...input.metadata, ...(input.report !== undefined && !hasReportUrl ? { report: input.report } : {}),
    ...(input.responseId ? { responseId: input.responseId } : {}), ...(input.toolsUsed ? { toolsUsed: input.toolsUsed.slice(0, 20) } : {}),
    ...(input.source ? { source: input.source } : {}), ...(input.channel ? { channel: input.channel } : {}) };
  if (Buffer.byteLength(JSON.stringify(result)) > 32_768) throw new Error("Chat completion metadata exceeds its limit.");
  return result;
}

async function finish(identity: AgentIdentity, turn: ChatTurnLease, input: CompleteChatTurnInput | null): Promise<boolean> {
  const metadata = input ? completionMetadata(input) : {};
  if (input && (!input.answer.trim() || input.answer.length > 24_000)) throw new Error("Chat answer exceeds its limit.");
  return storage(async () => {
    if (!isDemoMode()) {
      const { p_max_age_seconds: _maxAge, ...args } = argumentsFor(identity);
      void _maxAge;
      try { return await callAIDataRpc<boolean>("ai_chat_finish_turn", { ...args, p_session_id: turn.session.id,
        p_turn_id: turn.turnId, p_lease_token: turn.leaseToken, p_answer: input?.answer ?? null, p_metadata: metadata, p_failed: !input }); }
      catch (error) { if (error instanceof AIDataRpcError && error.code === "42501") return false; throw error; }
    }
    let scope;
    try { scope = await resolveAgentDataScope(identity); } catch { return false; }
    const record = AI_CHAT_SESSIONS.find((row) => row.session.id === turn.session.id);
    const saved = AI_CHAT_TURNS.find((row) => row.id === turn.turnId && row.sessionId === turn.session.id);
    if (!record || !saved || record.actorKey !== scope.actorKey || record.orgId !== identity.orgId || record.fingerprint !== scope.fingerprint || record.status !== "active" ||
      record.leaseToken !== turn.leaseToken || record.leaseTurnId !== turn.turnId || record.leaseExpiresAt <= Date.now() || saved.status !== "pending" ||
      Date.parse(record.session.expiresAt) <= Date.now() || Date.parse(record.session.idleExpiresAt) <= Date.now()) return false;
    saved.status = input ? "completed" : "failed"; saved.answer = input?.answer ?? null; saved.metadata = metadata;
    record.leaseToken = null; record.leaseTurnId = null; record.leaseExpiresAt = 0; activity(record);
    return true;
  });
}

export function completeChatTurn(identity: AgentIdentity, turn: ChatTurnLease, input: CompleteChatTurnInput): Promise<boolean> {
  return finish(identity, turn, input);
}

export function failChatTurn(identity: AgentIdentity, turn: ChatTurnLease): Promise<boolean> {
  return finish(identity, turn, null);
}
