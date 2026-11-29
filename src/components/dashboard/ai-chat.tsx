"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, Bot, Loader2, Plus, Sparkles, Square, User } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

interface Message {
  role: "user" | "assistant";
  content: string;
  toolsUsed?: string[];
  reportUrl?: string;
}

const INITIAL_AI_MESSAGE: Message = { role: "assistant", content: "ถามข้อมูลการมาทำงาน การลา OT และตารางงานตามสิทธิ์ของคุณได้ แชตจำบริบทต่อเนื่อง และกดเริ่มแชตใหม่เพื่อเริ่มเรื่องใหม่ได้" };

const SUGGESTIONS = [
  "วันนี้มีใครบันทึกการมาสายบ้าง",
  "สรุปคำขอลาเดือนนี้แยกตามสถานะ",
  "รวมชั่วโมง OT ที่อนุมัติในเดือนนี้",
  "แสดงตารางงานสัปดาห์หน้า",
  "คุณช่วยงานบุคคลอะไรได้บ้าง",
];

export function AiChat({
  channel = "dashboard",
  employeeId,
  compact = false,
}: {
  channel?: "dashboard" | "liff";
  employeeId?: string;
  compact?: boolean;
}) {
  const [messages, setMessages] = useState<Message[]>([INITIAL_AI_MESSAGE]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [hydrating, setHydrating] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const retryRef = useRef<{ message: string; requestId: string } | null>(null);
  const restoreGenerationRef = useRef(0);

  const restore = useCallback(async (signal?: AbortSignal) => {
    const generation = ++restoreGenerationRef.current;
    const response = await fetch(`/api/ai/session?channel=${channel}`, { cache: "no-store", signal });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "โหลดประวัติแชตไม่สำเร็จ");
    signal?.throwIfAborted();
    if (generation !== restoreGenerationRef.current) return data.session.id as string;
    setMessages([INITIAL_AI_MESSAGE, ...data.messages.map((item: { role: "user" | "assistant"; content: string; toolsUsed?: string[]; reportUrl?: string }) => ({ ...item }))]);
    return data.session.id as string;
  }, [channel]);

  useEffect(() => {
    const abort = new AbortController();
    void restore(abort.signal).catch((error) => { if (!abort.signal.aborted) toast.error(error instanceof Error ? error.message : "โหลดประวัติแชตไม่สำเร็จ"); })
      .finally(() => { if (!abort.signal.aborted) setHydrating(false); });
    const refresh = () => { if (!abortRef.current && document.visibilityState === "visible") void restore().catch(() => undefined); };
    window.addEventListener("focus", refresh); window.addEventListener("storage", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { abort.abort(); abortRef.current?.abort(); window.removeEventListener("focus", refresh); window.removeEventListener("storage", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [restore]);

  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" }); }, [messages, loading]);

  async function newChat() {
    abortRef.current?.abort(); abortRef.current = null; setLoading(false); setHydrating(true);
    restoreGenerationRef.current += 1;
    try {
      const response = await fetch(`/api/ai/session?channel=${channel}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "reset" }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "เริ่มแชตใหม่ไม่สำเร็จ");
      retryRef.current = null; setMessages([INITIAL_AI_MESSAGE]); setInput(""); setLoading(false);
      try { localStorage.setItem("ec-aihr-chat-sync", String(Date.now())); } catch { /* Browser storage is optional. */ }
    } catch (error) { toast.error(error instanceof Error ? error.message : "เริ่มแชตใหม่ไม่สำเร็จ"); }
    finally { setHydrating(false); }
  }

  async function send(text?: string) {
    const message = (text ?? input).trim();
    if (!message || loading || hydrating || abortRef.current) return;
    const abort = new AbortController(); abortRef.current = abort;
    const requestId = retryRef.current?.message === message ? retryRef.current.requestId : crypto.randomUUID();
    retryRef.current = { message, requestId }; setLoading(true);
    try {
      const initialSessionId = await restore(abort.signal);
      abort.signal.throwIfAborted();
      setInput(""); setMessages((current) => [...current, { role: "user", content: message }]);
      const response = await fetch("/api/mastra/agent", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, channel, employeeId, requestId }), signal: abort.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "ตอบคำถามไม่สำเร็จ");
      retryRef.current = null;
      if (data.sessionId !== initialSessionId) await restore(abort.signal);
      else setMessages((current) => [...current, { role: "assistant", content: data.response, toolsUsed: data.tools_used }]);
      try { localStorage.setItem("ec-aihr-chat-sync", String(Date.now())); } catch { /* Browser storage is optional. */ }
    } catch (error) {
      if (!abort.signal.aborted) { toast.error(error instanceof Error ? error.message : "ตอบคำถามไม่สำเร็จ"); await restore().catch(() => undefined); setInput(message); }
    } finally { if (abortRef.current === abort) { abortRef.current = null; setLoading(false); } }
  }

  return (
    <div className={cn("flex flex-col", compact ? "h-[calc(100vh-180px)]" : "h-[calc(100vh-160px)]")}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs text-navy-500">ผู้ช่วย AI สำหรับงานบุคคล</span>
        <Button type="button" variant="outline" size="sm" disabled={hydrating} onClick={() => void newChat()}><Plus className="h-3.5 w-3.5" />เริ่มแชตใหม่</Button>
      </div>
      {hydrating && <p role="status" className="mb-2 text-xs text-navy-500">กำลังโหลดประวัติแชต</p>}
      <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto px-1 pb-4">
        {messages.map((m, i) => (
          <Bubble key={i} message={m} />
        ))}
        {loading && (
          <div className="flex items-center gap-3 px-2 text-sm text-navy-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            กำลังค้นและตรวจสอบข้อมูล
          </div>
        )}
      </div>

      {messages.length <= 1 && (
        <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {SUGGESTIONS.map((s) => (
            <Button type="button" variant="outline" disabled={hydrating || loading}
              key={s}
              onClick={() => send(s)}
              className="rounded-lg border border-navy-100 bg-white p-3 text-left text-sm text-navy-700 transition-colors hover:border-orange-200 hover:bg-orange-50"
            >
              <div className="flex items-start gap-2">
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-orange-500" />
                <span>{s}</span>
              </div>
            </Button>
          ))}
        </div>
      )}

      <div className="rounded-xl border border-navy-200 bg-white p-2 shadow-soft">
        <Textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder="ถามข้อมูลและระบุช่วงวันที่ที่ต้องการ"
          className="min-h-[44px] resize-none border-0 px-2 py-2 shadow-none focus-visible:ring-0"
        />
        <div className="flex items-center justify-between border-t border-navy-100 px-2 pt-2">
          <span className="text-[11px] text-navy-400">ข้อมูลตามสิทธิ์ของคุณ · แชตจำบริบทต่อเนื่อง</span>
          <Button onClick={() => loading ? abortRef.current?.abort() : void send()} disabled={hydrating || (!loading && !input.trim())} size="sm">
            {loading ? <Square className="h-3.5 w-3.5" /> : <ArrowUp className="h-3.5 w-3.5" />}
            {loading ? "หยุด" : "ส่ง"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Bubble({ message }: { message: Message }) {
  if (message.role === "user") {
    return (
      <div className="flex items-start justify-end gap-3">
        <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-navy-900 px-4 py-2.5 text-sm text-white shadow-soft">
          {message.content}
        </div>
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-navy-100 text-navy-700">
          <User className="h-4 w-4" />
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-3">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-orange-400 text-white">
        <Bot className="h-4 w-4" />
      </div>
      <div className="max-w-[85%] space-y-1">
        <div className="rounded-2xl rounded-tl-sm border border-navy-100 bg-white px-4 py-2.5 text-sm text-navy-900 shadow-soft whitespace-pre-wrap">
          {message.content}
        </div>
        {message.toolsUsed && message.toolsUsed.length > 0 && (
          <div className="flex flex-wrap gap-1 px-1">
            {message.toolsUsed.slice(0, 1).map((tool) => (
              <span
                key={tool}
                className="rounded-full border border-navy-100 bg-navy-50 px-2 py-0.5 text-[10px] text-navy-500"
              >
                ตรวจสอบข้อมูลจากระบบแล้ว
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
