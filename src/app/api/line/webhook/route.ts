import { NextResponse } from "next/server";
import {
  AiCreditServiceUnavailableError,
  consumeAiCredits,
} from "@/lib/ai-credits";
import { runAgent } from "@/lib/mastra/agent";
import { createHash } from "node:crypto";
import { identityForLineUser } from "@/lib/ai/identity";
import { openAIKey } from "@/lib/ai/config";
import { beginChatTurn, completeChatTurn, failChatTurn, resetChatSession, type BeginChatTurnResult } from "@/lib/ai/chat-store";
import { consumeActionToken, getEmployeeByLineId, inspectActionToken } from "@/lib/data";
import {
  type LineEvent,
  replyFlex,
  replyText,
  verifyLineSignature,
} from "@/lib/line/client";
import { applyDecision, authorizeApprover } from "@/lib/line/approvals";
import { buildDecisionResultCard, rejectionReasonQuickReply } from "@/lib/line/flex";
import {
  hasPendingRejection,
  setPendingRejection,
  takePendingRejection,
} from "@/lib/line/pending-rejection";
import type { ActionTokenKind } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function GET() {
  return NextResponse.json({ ok: true, service: "ec-aihr.line.webhook" });
}

export async function POST(req: Request) {
  const raw = await req.text();
  const signature = req.headers.get("x-line-signature");

  if (process.env.LINE_CHANNEL_SECRET) {
    if (!verifyLineSignature(raw, signature)) {
      return NextResponse.json({ ok: false, error: "invalid signature" }, { status: 401 });
    }
  }

  const body = JSON.parse(raw) as { events?: LineEvent[] };
  const events = body.events ?? [];

  await Promise.all(events.map(handleEvent));

  return NextResponse.json({ ok: true, processed: events.length });
}

async function handleEvent(ev: LineEvent) {
  // Debug: every webhook event prints the userId so you can compare it
  // against employees.line_user_id in Supabase.
  console.log("[LINE webhook]", {
    type: ev.type,
    userId: ev.source?.userId,
    sourceType: ev.source?.type,
    messageType: ev.message?.type,
    postbackData: ev.postback?.data?.slice(0, 80),
  });
  if (ev.type === "postback") return handlePostback(ev);
  if (ev.type === "message" && ev.message?.type === "text") return handleTextMessage(ev);
  if (ev.type === "follow") {
    // User just added the OA as a friend — log so we know when this happens
    console.log("[LINE webhook] follow event — user is now a friend", { userId: ev.source?.userId });
  }
  if (ev.type === "unfollow") {
    console.log("[LINE webhook] unfollow event", { userId: ev.source?.userId });
  }
}

// =========================================================================
// Postback: supervisor pressed Approve / Reject on a Flex card
// =========================================================================

async function handlePostback(ev: LineEvent) {
  const replyToken = ev.replyToken;
  const userId = ev.source?.userId;
  const data = ev.postback?.data ?? "";
  if (!replyToken || !userId) return;

  const params = new URLSearchParams(data);
  const action = params.get("action");
  const kind = params.get("kind") as ActionTokenKind | null;
  const tokenStr = params.get("token");

  if ((action !== "approve" && action !== "reject") || !kind || !tokenStr) {
    await replyText(replyToken, "ลิงก์ไม่ถูกต้อง");
    return;
  }

  const me = await getEmployeeByLineId(userId);
  // Check the card and the approver BEFORE using the card up, so a refused
  // click (for example during an expired trial) leaves it usable afterwards.
  const card = await inspectActionToken(tokenStr, me?.id ?? null);
  if (!card.ok) {
    await replyText(replyToken, `ไม่สามารถดำเนินการได้: ${tokenFailureText(card.reason)}`);
    return;
  }
  if (card.token.kind !== kind || card.token.action !== action) {
    await replyText(replyToken, "ลิงก์ไม่ถูกต้อง");
    return;
  }
  const allowed = await authorizeApprover(card.token.kind, card.token.request_id, me?.id);
  if (!allowed.ok) {
    await replyText(replyToken, `ไม่สามารถดำเนินการได้: ${allowed.reason}`);
    return;
  }
  const consumed = await consumeActionToken(tokenStr, me?.id ?? null);
  if (!consumed.ok) {
    await replyText(replyToken, `ไม่สามารถดำเนินการได้: ${tokenFailureText(consumed.reason)}`);
    return;
  }
  const requestKind = consumed.token.kind;

  if (action === "approve") {
    const result = await applyDecision(requestKind, consumed.token.request_id, "approved", allowed.approver.id);
    if (!result.ok) {
      await replyText(replyToken, `ไม่สามารถอนุมัติได้: ${result.reason}`);
      return;
    }
    await replyFlex(
      replyToken,
      buildDecisionResultCard({
        kind: requestKind,
        status: "approved",
        title: kindTitle(requestKind),
        detail: "บันทึกการอนุมัติเรียบร้อย ระบบแจ้งพนักงานแล้ว",
      }),
    );
    return;
  }

  setPendingRejection(userId, requestKind, consumed.token.request_id);
  await replyText(
    replyToken,
    "กรุณาพิมพ์เหตุผลที่ไม่อนุมัติเป็นข้อความถัดไป (มีเวลา 5 นาที)",
    rejectionReasonQuickReply(),
  );
}

// =========================================================================
// Text message: either rejection-reason follow-up OR pass to AI agent
// =========================================================================

async function handleTextMessage(ev: LineEvent) {
  const replyToken = ev.replyToken;
  const userId = ev.source?.userId;
  const text = ev.message?.text ?? "";
  if (!replyToken) return;

  // 1. Is the user mid-rejection?
  if (userId && hasPendingRejection(userId)) {
    const pending = takePendingRejection(userId);
    if (pending) {
      const me = await getEmployeeByLineId(userId);
      const result = await applyDecision(
        pending.kind,
        pending.requestId,
        "rejected",
        me?.id ?? "system",
        text.trim(),
      );
      if (!result.ok) {
        await replyText(replyToken, `บันทึกไม่สำเร็จ: ${result.reason}`);
        return;
      }
      await replyFlex(
        replyToken,
        buildDecisionResultCard({
          kind: pending.kind,
          status: "rejected",
          title: kindTitle(pending.kind),
          detail: "บันทึกการไม่อนุมัติเรียบร้อย ระบบแจ้งพนักงานแล้ว",
          reason: text.trim(),
        }),
      );
      return;
    }
  }

  // 2. Otherwise route to the AI agent, only in a one-to-one chat (never in a
  // group or room, where others would read the answer) and only for active
  // employees of an organization in good standing (identityForLineUser).
  if (ev.source?.type !== "user") return;
  const identity = userId ? await identityForLineUser(userId) : null;
  if (!identity) {
    await replyText(
      replyToken,
      "ผู้ช่วย AI ใช้ได้เฉพาะหัวหน้างาน HR ผู้บริหาร และเจ้าของบริษัทที่ได้รับอนุมัติแล้ว ส่วนการลงเวลา ขอลา และ OT ใช้ได้จากเมนูด้านล่าง",
    );
    return;
  }
  if (/^(?:เริ่มแชตใหม่|เริ่มแชทใหม่|new chat|reset chat|重新开始)$/i.test(text.trim())) {
    try {
      await resetChatSession(identity);
      await replyText(replyToken, "เริ่มแชตใหม่แล้ว คุณสามารถถามข้อมูลการมาทำงาน การลา OT และตารางงานตามสิทธิ์ของคุณได้");
    } catch {
      await replyText(replyToken, "ยังไม่สามารถเริ่มแชตใหม่ได้ กรุณาลองใหม่อีกครั้ง");
    }
    return;
  }
  const requestId = ev.message?.id ? `line:${ev.message.id}` : `line:${ev.timestamp ?? Date.now()}:${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
  let turn: BeginChatTurnResult;
  try {
    if (!text.trim()) { await replyText(replyToken, "กรุณาพิมพ์คำถามที่ต้องการ"); return; }
    turn = await beginChatTurn(identity, { requestId, message: text.trim().slice(0, 4000) });
  } catch {
    await replyText(replyToken, "ระบบบันทึกแชตยังไม่พร้อมใช้งาน กรุณาติดต่อผู้ดูแลและลองใหม่");
    return;
  }
  if (turn.status === "busy") { await replyText(replyToken, "แชตนี้กำลังตอบข้อความอื่น กรุณารอสักครู่แล้วส่งใหม่"); return; }
  if (turn.status === "duplicate") { await replyText(replyToken, turn.cachedAnswer); return; }
  if (!openAIKey()) {
    await failChatTurn(identity, turn).catch(() => undefined);
    await replyText(replyToken, "ผู้ช่วย AI ยังไม่ได้ตั้งค่าการเชื่อมต่อ กรุณาติดต่อผู้ดูแล");
    return;
  }
  try {
    const credit = await consumeAiCredits({
      orgId: identity.orgId,
      credits: 1,
      feature: "line_assistant",
      idempotencyKey: `chat:${turn.session.id}:${createHash("sha256").update(turn.requestId).digest("hex").slice(0, 32)}`,
      actorEmployeeId: identity.actorEmployeeId,
    });
    if (!credit.allowed) {
      await failChatTurn(identity, turn);
      await replyText(
        replyToken,
        "เครดิต AI ขององค์กรหมดแล้ว กรุณาติดต่อผู้ดูแลเพื่ออัปเกรดแพ็กเกจ",
      );
      return;
    }
    const result = await runAgent(text, { identity, sessionId: turn.session.id, history: turn.history, signal: AbortSignal.timeout(45_000) });
    const committed = await completeChatTurn(identity, turn, { answer: result.response, report: result.output.report,
      responseId: result.responseId, toolsUsed: result.tools_used, source: result.source, channel: "line" });
    if (!committed) { await replyText(replyToken, "แชตเปลี่ยนแล้ว กรุณาส่งคำถามใหม่"); return; }
    await replyText(replyToken, result.response);
  } catch (error) {
    await failChatTurn(identity, turn).catch(() => undefined);
    if (error instanceof AiCreditServiceUnavailableError) {
      await replyText(replyToken, "ระบบเครดิต AI ไม่พร้อมใช้งานชั่วคราว กรุณาลองใหม่อีกครั้ง");
      return;
    }
    await replyText(replyToken, "ไม่สามารถตอบคำถามนี้ได้ชั่วคราว กรุณาระบุรายละเอียดแล้วลองใหม่");
  }
}

function tokenFailureText(reason: string): string {
  if (/already used/i.test(reason)) return "การ์ดนี้ถูกใช้ไปแล้ว";
  if (/expired/i.test(reason)) return "การ์ดนี้หมดอายุแล้ว";
  if (/not intended/i.test(reason)) return "การ์ดนี้ไม่ได้ส่งถึงคุณ";
  return "ไม่พบรายการนี้ในระบบ";
}

function kindTitle(kind: ActionTokenKind): string {
  switch (kind) {
    case "leave":        return "คำขอลา";
    case "overtime":     return "คำขอ OT";
    case "contact":      return "ขอเข้าพบ";
    case "registration": return "ใบสมัครพนักงาน";
  }
}
