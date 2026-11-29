export const DEFAULT_AI_MODEL = "gpt-6.1-sol";
export const AI_MAX_TURNS = 6;
export const AI_MAX_SQL_EXECUTIONS = 3;
export const AI_TIMEOUT_MS = 120_000;

export function aiModel(): string {
  return process.env.AI_MODEL?.trim() || DEFAULT_AI_MODEL;
}

export function openAIKey(): string | null {
  const value = process.env.OPENAI_API_KEY?.trim();
  return value && value !== "your-openai-api-key" ? value : null;
}

export function storeOpenAIResponses(): boolean {
  return process.env.OPENAI_STORE_RESPONSES?.trim().toLowerCase() === "true";
}
