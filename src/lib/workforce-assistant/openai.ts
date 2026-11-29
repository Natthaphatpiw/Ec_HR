import "server-only";
import { openAIKey } from "@/lib/ai/config";
export { runSharedAgent as runOpenAIWorkforceAssistant } from "@/lib/ai/runtime";
export function isOpenAIWorkforceAssistantConfigured(): boolean { return openAIKey() !== null; }
