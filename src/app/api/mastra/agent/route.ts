import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { aiCreditHeaders, consumeAiCredits } from "@/lib/ai-credits";
import { beginChatTurn, completeChatTurn, failChatTurn, type ChatTurnLease } from "@/lib/ai/chat-store";
import { chatErrorResponse, chatRequestId } from "@/lib/ai/chat-http";
import { resolveWebAgentIdentity, type AgentIdentity } from "@/lib/ai/identity";
import { runAgent } from "@/lib/mastra/agent";
import { isSameOriginRequest } from "@/lib/request-origin";
import { openAIKey } from "@/lib/ai/config";

export const runtime = "nodejs";
export const maxDuration = 120;
const requestSchema = z.object({ message: z.string().trim().min(1).max(4000),
  channel: z.enum(["dashboard", "liff"]).default("dashboard"), employeeId: z.string().optional(), requestId: z.string().max(128).optional() });

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Invalid origin." }, { status: 403 });
  let identity: AgentIdentity | null = null;
  let lease: ChatTurnLease | undefined;
  try {
    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "A valid message and channel are required." }, { status: 400 });
    identity = await resolveWebAgentIdentity(parsed.data.channel === "liff" ? "liff" : "web");
    if (!identity) return NextResponse.json({ error: "Authorization is required." }, { status: 401 });
    if (parsed.data.employeeId && parsed.data.employeeId !== identity.actorEmployeeId) return NextResponse.json({ error: "Employee scope does not match." }, { status: 403 });
    const turn = await beginChatTurn(identity, { requestId: chatRequestId(request, parsed.data.requestId), message: parsed.data.message });
    if (turn.status === "busy") return NextResponse.json({ code: "chat_busy", error: "แชตนี้กำลังประมวลผลข้อความอื่น กรุณารอสักครู่" }, { status: 409, headers: { "Retry-After": "3" } });
    if (turn.status === "duplicate") return NextResponse.json({ response: turn.cachedAnswer, tools_used: turn.cachedMetadata?.toolsUsed ?? [], sessionId: turn.session.id, source: turn.cachedMetadata?.source }, { headers: { "Cache-Control": "private, no-store" } });
    lease = turn;
    if (!openAIKey()) {
      await failChatTurn(identity, turn); lease = undefined;
      return NextResponse.json({ code: "ai_not_configured", error: "ผู้ช่วย AI ยังไม่ได้ตั้งค่าการเชื่อมต่อ กรุณาติดต่อผู้ดูแล" }, { status: 503, headers: { "Retry-After": "30" } });
    }
    const credit = await consumeAiCredits({ orgId: identity.orgId, credits: 1,
      feature: parsed.data.channel === "liff" ? "liff_assistant" : "dashboard_assistant",
      idempotencyKey: `chat:${turn.session.id}:${createHash("sha256").update(turn.requestId).digest("hex").slice(0, 32)}`,
      actorEmployeeId: identity.actorEmployeeId });
    if (!credit.allowed) {
      await failChatTurn(identity, turn); lease = undefined;
      return NextResponse.json({ code: "ai_credit_limit_reached", error: "เครดิต AI ของแพ็กเกจนี้หมดแล้ว กรุณาติดต่อผู้ดูแล", plan: credit.planCode, remaining: credit.remainingCredits, resetsAt: credit.periodEnd }, { status: 402, headers: aiCreditHeaders(credit) });
    }
    const result = await runAgent(parsed.data.message, { identity, sessionId: turn.session.id, history: turn.history, signal: request.signal });
    request.signal.throwIfAborted();
    const committed = await completeChatTurn(identity, turn, { answer: result.response, report: result.output.report, responseId: result.responseId, toolsUsed: result.tools_used, source: result.source, channel: identity.channel });
    lease = undefined;
    if (!committed) return NextResponse.json({ code: "chat_changed", error: "แชตเปลี่ยนแล้ว กรุณาโหลดประวัติและส่งข้อความใหม่" }, { status: 409 });
    return NextResponse.json({ response: result.response, tools_used: result.tools_used, sessionId: turn.session.id, source: result.source }, { headers: { ...aiCreditHeaders(credit), "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (identity && lease) await failChatTurn(identity, lease).catch(() => undefined);
    return chatErrorResponse(error);
  }
}
