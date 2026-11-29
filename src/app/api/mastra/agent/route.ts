import { NextResponse } from "next/server";
import { runAgent } from "@/lib/mastra/agent";
import { agentScopeForLiffSession } from "@/lib/mastra/scope";

export const runtime = "nodejs";

const MAX_MESSAGE_LENGTH = 4000;

/**
 * HR assistant for the LIFF "AI Assistant" tab. The caller is the verified
 * LINE session (an active supervisor, HR, executive or owner of an
 * organization in good standing); ids in the request body are ignored.
 */
export async function POST(req: Request) {
  try {
    const scope = await agentScopeForLiffSession();
    if (!scope) {
      return NextResponse.json({ error: "Authorization is required." }, { status: 401 });
    }
    const body = (await req.json().catch(() => null)) as { message?: unknown; employeeId?: unknown } | null;
    const message = typeof body?.message === "string" ? body.message.trim() : "";
    if (!message) {
      return NextResponse.json({ error: "message is required" }, { status: 400 });
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json({ error: "message is too long" }, { status: 413 });
    }
    if (typeof body?.employeeId === "string" && body.employeeId && body.employeeId !== scope.actor.id) {
      return NextResponse.json({ error: "Employee scope does not match." }, { status: 403 });
    }
    const result = await runAgent(message, { scope, channel: "liff" });
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    console.error("[agent] request failed", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json({ error: "The assistant is unavailable right now." }, { status: 500 });
  }
}
