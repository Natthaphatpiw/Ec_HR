import { NextResponse } from "next/server";
import { getChatSession, resetChatSession } from "@/lib/ai/chat-store";
import { resolveWebAgentIdentity } from "@/lib/ai/identity";
import { chatErrorResponse } from "@/lib/ai/chat-http";
import { isSameOriginRequest } from "@/lib/request-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store, max-age=0" };

async function identity(request: Request) {
  const channel = new URL(request.url).searchParams.get("channel") ?? "dashboard";
  if (channel !== "dashboard" && channel !== "liff") return null;
  return resolveWebAgentIdentity(channel === "liff" ? "liff" : "web");
}

export async function GET(request: Request) {
  try {
    const actor = await identity(request);
    if (!actor) return NextResponse.json({ error: "Authorization is required." }, { status: 401, headers });
    return NextResponse.json(await getChatSession(actor), { headers });
  } catch (error) { return chatErrorResponse(error); }
}

export async function POST(request: Request) {
  // Reset is a state change. Accept only a same-origin request carrying its JSON intent.
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Invalid origin." }, { status: 403, headers });
  try {
    const body = await request.json().catch(() => null);
    if (body?.action !== "reset") return NextResponse.json({ error: "Reset action is required." }, { status: 400, headers });
    const actor = await identity(request);
    if (!actor) return NextResponse.json({ error: "Authorization is required." }, { status: 401, headers });
    return NextResponse.json(await resetChatSession(actor), { headers });
  } catch (error) { return chatErrorResponse(error); }
}
