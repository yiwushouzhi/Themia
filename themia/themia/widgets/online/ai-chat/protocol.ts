// Wire protocol for the AI chat widgets (Trae / DeepSeek).
//
// Both widgets speak the same OpenAI-style "chat completions" contract, which
// is what DeepSeek serves natively and what every Trae-compatible gateway
// (local proxy, relay, self-hosted model server) exposes. Nothing here talks to
// the network: `buildChatRequest` / `parseChatResponse` are pure so the request
// shape is unit-tested and the component only owns state.

export type ChatRole = 'user' | 'assistant';

/** One turn as the widget stores and renders it. */
export interface ChatMessage {
  role: ChatRole;
  content: string;
  /** DeepSeek reasoner's chain of thought, when the endpoint returns one. */
  reasoning?: string;
  /** Epoch ms the turn was recorded. */
  at: number;
  /** A locally-recorded failure bubble (never sent back to the endpoint). */
  error?: boolean;
}

/** The persisted, user-facing settings the request is built from. */
export interface ChatSettings {
  endpoint: string;
  model: string;
  apiKey: string;
  systemPrompt: string;
}

export interface WireMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** OpenAI-style request body. `stream` is always false: Tauri's `http_post`
 *  resolves with the whole body, so a stream would have nothing to read. */
export interface ChatRequestBody {
  model: string;
  messages: WireMessage[];
  stream: false;
}

/** How many past turns are replayed per request. Keeps the prompt bounded so a
 *  long desktop conversation cannot grow the bill without limit. */
export const DEFAULT_HISTORY_LIMIT = 20;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : null;
}

/**
 * Accept what a user actually types as an endpoint and return a full chat
 * completions URL:
 *   `api.deepseek.com`                   → `https://api.deepseek.com/v1/chat/completions`
 *   `https://api.deepseek.com/v1`        → `https://api.deepseek.com/v1/chat/completions`
 *   `https://host/v1/chat/completions`   → unchanged
 *   `https://host/custom/path`           → `https://host/custom/path/chat/completions`
 */
export function normalizeEndpoint(raw: string): string {
  let url = raw.trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  url = url.replace(/\/+$/, '');
  const lower = url.toLowerCase();
  if (lower.endsWith('/chat/completions')) return url;
  if (lower.endsWith('/v1')) return `${url}/chat/completions`;
  // No path at all (just the origin) is the common "paste the base URL" case.
  const afterScheme = url.slice(url.indexOf('://') + 3);
  if (!afterScheme.includes('/')) return `${url}/v1/chat/completions`;
  return `${url}/chat/completions`;
}

/** Auth + content negotiation headers. The backend restricts names to an
 *  allow-list, and these two are all an OpenAI-compatible API requires. */
export function chatHeaders(apiKey: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey.trim()}`,
  };
}

/**
 * Build the request body from the settings and the stored history. Failure
 * bubbles are dropped (they are UI, not conversation) and only the newest
 * `limit` turns are replayed, oldest first.
 */
export function buildChatRequest(
  settings: ChatSettings,
  history: ChatMessage[],
  limit = DEFAULT_HISTORY_LIMIT,
): ChatRequestBody {
  const messages: WireMessage[] = [];
  const system = settings.systemPrompt.trim();
  if (system) messages.push({ role: 'system', content: system });
  const usable = history.filter(m => !m.error && m.content.trim() !== '');
  for (const m of usable.slice(-limit)) {
    messages.push({ role: m.role, content: m.content });
  }
  return { model: settings.model.trim(), messages, stream: false };
}

/**
 * Read the assistant text out of an OpenAI-style response. Accepts DeepSeek's
 * `reasoning_content` alongside `content`. Throws with the API's own message
 * when the payload is an error body, because that is the only explanation the
 * user can act on ("invalid api key", "insufficient balance").
 */
export function parseChatResponse(text: string): { content: string; reasoning?: string } {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    throw new Error('Response was not JSON');
  }
  const rec = asRecord(root);
  if (!rec) throw new Error('Response was not a JSON object');
  const error = asRecord(rec.error);
  if (error && typeof error.message === 'string' && error.message) {
    throw new Error(error.message);
  }
  const choices = rec.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error('Response contained no choices');
  }
  const message = asRecord(asRecord(choices[0])?.message);
  if (!message) throw new Error('Response contained no message');
  const content = typeof message.content === 'string' ? message.content : '';
  const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content : undefined;
  if (!content && !reasoning) throw new Error('Response was empty');
  return reasoning ? { content, reasoning } : { content };
}
