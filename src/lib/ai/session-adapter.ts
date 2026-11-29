import { assistant, user, type AgentInputItem, type Session } from "@openai/agents";
import type { ChatMessage } from "./chat-store";

/** SDK writes are staged. Only the DAL's guarded completion commits a turn. */
export class StagedChatSession implements Session {
  private items: AgentInputItem[];

  constructor(private readonly sessionId: string, history: ChatMessage[]) {
    this.items = history.slice(-40).map((message) =>
      message.role === "user" ? user(message.content) : assistant(message.content),
    );
  }

  async getSessionId(): Promise<string> { return this.sessionId; }
  async getItems(limit?: number): Promise<AgentInputItem[]> {
    const items = limit === undefined ? this.items : limit <= 0 ? [] : this.items.slice(-limit);
    return structuredClone(items);
  }
  async addItems(items: AgentInputItem[]): Promise<void> {
    this.items.push(...structuredClone(items));
  }
  async popItem(): Promise<AgentInputItem | undefined> { return this.items.pop(); }
  async clearSession(): Promise<void> { this.items = []; }
}
