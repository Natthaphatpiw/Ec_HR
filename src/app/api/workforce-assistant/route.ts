import { createHash } from "node:crypto";
import { isSameOriginRequest } from "@/lib/request-origin";
import { NextResponse } from "next/server";
import { aiCreditHeaders, consumeAiCredits } from "@/lib/ai-credits";
import { beginChatTurn, completeChatTurn, failChatTurn, type ChatTurnLease } from "@/lib/ai/chat-store";
import { chatErrorResponse, chatRequestId } from "@/lib/ai/chat-http";
import { resolveWebAgentIdentity, type AgentIdentity } from "@/lib/ai/identity";
import { scopedReportUrl } from "@/lib/ai/report";
import { AiRuntimeError, runSharedAgent } from "@/lib/ai/runtime";
import { openAIKey } from "@/lib/ai/config";
import { acquireWorkforceAssistantConcurrency, checkWorkforceAssistantRateLimit, WorkforceAssistantRateLimitUnavailableError, workforceAssistantClientKey } from "@/lib/workforce-assistant/rate-limit";
import { workforceAssistantRequestSchema } from "@/lib/workforce-assistant/schema";
import { chunkText, encodeStreamEvent } from "@/lib/workforce-assistant/stream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

function replay(answer: string, metadata: Record<string, unknown>, sessionId: string) {
  const responseId = typeof metadata.responseId === "string" ? metadata.responseId : "cached";
  const source = metadata.source === "openai" ? "openai" : "deterministic";
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(encodeStreamEvent({ type: "start", responseId, source }));
    for (const delta of chunkText(answer)) controller.enqueue(encodeStreamEvent({ type: "delta", delta }));
    controller.enqueue(encodeStreamEvent({ type: "done", answer, responseId, continuationToken: "", reportUrl: typeof metadata.reportUrl === "string" ? metadata.reportUrl : null, source, sessionId }));
    controller.close();
  } });
  return new Response(body, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Invalid origin." }, { status: 403 });
  let identity: AgentIdentity | null = null;
  let lease: ChatTurnLease | undefined;
  let release: (() => void) | undefined;
  try {
    identity = await resolveWebAgentIdentity("web");
    if (!identity) return NextResponse.json({ error: "Authorization is required." }, { status: 401 });
    const parsed = workforceAssistantRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "A valid message is required." }, { status: 400 });
    const turn = await beginChatTurn(identity, { requestId: chatRequestId(request, parsed.data.requestId), message: parsed.data.message });
    if (turn.status === "busy") return NextResponse.json({ code: "chat_busy", error: "แชตนี้กำลังตอบข้อความอื่น กรุณารอสักครู่" }, { status: 409, headers: { "Retry-After": "3" } });
    if (turn.status === "duplicate") return replay(turn.cachedAnswer, turn.cachedMetadata ?? {}, turn.session.id);
    lease = turn;
    if (!openAIKey()) {
      await failChatTurn(identity, turn); lease = undefined;
      return NextResponse.json({ code: "ai_not_configured", error: "ผู้ช่วย AI ยังไม่ได้ตั้งค่าการเชื่อมต่อ กรุณาติดต่อผู้ดูแล" }, { status: 503, headers: { "Retry-After": "30" } });
    }
    const clientKey = workforceAssistantClientKey(request);
    const rate = await checkWorkforceAssistantRateLimit({ organizationId: identity.orgId, clientKey });
    const rateHeaders = { "X-RateLimit-Limit": String(rate.limit), "X-RateLimit-Remaining": String(rate.remaining), "X-RateLimit-Reset": String(rate.resetAtSeconds) };
    if (!rate.allowed) {
      await failChatTurn(identity, turn); lease = undefined;
      return NextResponse.json({ error: "Too many requests. Please try again shortly." }, { status: 429, headers: { ...rateHeaders, "Retry-After": String(rate.retryAfterSeconds) } });
    }
    const concurrency = acquireWorkforceAssistantConcurrency({ organizationId: identity.orgId, clientKey });
    if (!concurrency.allowed) {
      await failChatTurn(identity, turn); lease = undefined;
      return NextResponse.json({ error: "The assistant is busy. Please try again shortly." }, { status: 429, headers: { ...rateHeaders, "Retry-After": String(concurrency.retryAfterSeconds) } });
    }
    release = concurrency.release;
    const credit = await consumeAiCredits({ orgId: identity.orgId, credits: 3, feature: "workforce_report",
      idempotencyKey: `chat:${turn.session.id}:${createHash("sha256").update(turn.requestId).digest("hex").slice(0, 32)}`, actorEmployeeId: identity.actorEmployeeId });
    if (!credit.allowed) {
      release(); release = undefined;
      await failChatTurn(identity, turn); lease = undefined;
      return NextResponse.json({ code: "ai_credit_limit_reached", error: "Monthly AI credits are exhausted.", plan: credit.planCode, remaining: credit.remainingCredits, resetsAt: credit.periodEnd }, { status: 402, headers: { ...rateHeaders, ...aiCreditHeaders(credit) } });
    }
    const actor = identity;
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    request.signal.addEventListener("abort", onAbort, { once: true });
    if (request.signal.aborted) abort.abort();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        let committed = false;
        try {
          const result = await runSharedAgent({ identity: actor, message: parsed.data.message,
            sessionId: turn.session.id, history: turn.history, signal: abort.signal,
            onProgress(status) { if (!abort.signal.aborted) controller.enqueue(encodeStreamEvent({ type: "status", status })); } });
          abort.signal.throwIfAborted();
          const reportUrl = await scopedReportUrl(actor, result);
          committed = await completeChatTurn(actor, turn, { answer: result.response, report: result.output.report,
            responseId: result.responseId, toolsUsed: result.tools_used, source: result.source, channel: actor.channel, metadata: { reportUrl } });
          if (!committed) throw new Error("chat_changed");
          abort.signal.throwIfAborted();
          controller.enqueue(encodeStreamEvent({ type: "start", responseId: result.responseId, source: result.source }));
          for (const delta of chunkText(result.response)) controller.enqueue(encodeStreamEvent({ type: "delta", delta }));
          controller.enqueue(encodeStreamEvent({ type: "done", answer: result.response, responseId: result.responseId,
            continuationToken: "", reportUrl, source: result.source, sessionId: turn.session.id }));
          controller.close();
        } catch (error) {
          if (!committed) await failChatTurn(actor, turn).catch(() => undefined);
          if (!abort.signal.aborted) {
            controller.enqueue(encodeStreamEvent({ type: "error", message: error instanceof AiRuntimeError ? error.message : "ไม่สามารถตอบข้อความนี้ได้ แชตอาจเปลี่ยนแล้ว กรุณาลองใหม่" }));
            controller.close();
          }
        } finally {
          concurrency.release();
          request.signal.removeEventListener("abort", onAbort);
        }
      },
      async cancel() { abort.abort(); concurrency.release(); await failChatTurn(actor, turn).catch(() => undefined); request.signal.removeEventListener("abort", onAbort); },
    });
    lease = undefined; release = undefined;
    return new Response(body, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "private, no-store, max-age=0", "X-Accel-Buffering": "no", ...rateHeaders, ...aiCreditHeaders(credit), "X-Concurrency-Limit": String(concurrency.limit), "X-Concurrency-Remaining": String(concurrency.remaining) } });
  } catch (error) {
    release?.();
    if (identity && lease) await failChatTurn(identity, lease).catch(() => undefined);
    if (error instanceof WorkforceAssistantRateLimitUnavailableError) return NextResponse.json({ error: "The assistant quota service is unavailable." }, { status: 503, headers: { "Retry-After": "30" } });
    return chatErrorResponse(error);
  }
}
