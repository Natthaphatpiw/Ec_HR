import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { AiCreditServiceUnavailableError } from "@/lib/ai-credits";
import { ChatStoreUnavailableError, ChatRequestConflictError } from "./chat-store";
import { AiRuntimeError } from "./runtime";

export function chatRequestId(request: Request, bodyId?: unknown): string {
  const supplied = typeof bodyId === "string" ? bodyId.trim() : request.headers.get("x-idempotency-key")?.trim();
  if (supplied && (supplied.length > 128 || !/^[\w:.-]+$/.test(supplied))) throw new Error("Invalid request identifier.");
  return supplied || randomUUID();
}

export function chatErrorResponse(error: unknown): NextResponse {
  if (error instanceof ChatRequestConflictError) return NextResponse.json({ code: error.code, error: "This request identifier belongs to a different message." }, { status: 409 });
  if (error instanceof ChatStoreUnavailableError || error instanceof AiCreditServiceUnavailableError) {
    return NextResponse.json({ code: "chat_service_unavailable", error: "ระบบบันทึกแชตหรือเครดิต AI ยังไม่พร้อมใช้งาน กรุณาติดต่อผู้ดูแลและลองใหม่" }, { status: 503, headers: { "Retry-After": "30" } });
  }
  if (error instanceof AiRuntimeError) return NextResponse.json({ code: error.code, error: error.message }, { status: 502 });
  if (error instanceof Error && /request identifier|Invalid chat message/i.test(error.message)) {
    return NextResponse.json({ error: "Invalid chat request." }, { status: 400 });
  }
  console.error("[ai] request failed", error instanceof Error ? error.name : "unknown");
  return NextResponse.json({ error: "ไม่สามารถประมวลผลข้อความได้ กรุณาลองใหม่" }, { status: 500 });
}
