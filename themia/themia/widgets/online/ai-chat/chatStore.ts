// Per-widget conversation persistence for the AI chat widgets.
//
// A conversation belongs to ONE widget instance, so the storage key carries the
// widget id. The layout store is deliberately not used: a chat transcript is
// large, changes on every keystroke-sized turn, and would otherwise re-broadcast
// the whole layout on each message. Values go through `writeShared` so a
// widget's own pop-out window and its desktop instance converge.

import { onStorageKey, writeShared } from '../../../src/sync.ts';
import { logger } from '../../../src/debugLog.ts';
import type { ChatMessage } from './protocol.ts';

const VERSION = 1;
/** Hard cap so a long-lived widget cannot fill localStorage. */
export const MAX_STORED_MESSAGES = 200;

interface StoredChat {
  version: number;
  messages: ChatMessage[];
}

export function chatStorageKey(widgetId: string): string {
  return `themia-ai-chat:${widgetId}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : null;
}

function parseMessage(value: unknown): ChatMessage | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const role = rec.role;
  const content = rec.content;
  const at = rec.at;
  if (role !== 'user' && role !== 'assistant') return null;
  if (typeof content !== 'string') return null;
  if (typeof at !== 'number' || !Number.isFinite(at)) return null;
  const message: ChatMessage = { role, content, at };
  if (typeof rec.reasoning === 'string' && rec.reasoning) message.reasoning = rec.reasoning;
  if (rec.error === true) message.error = true;
  return message;
}

/** Read and validate the stored transcript. A corrupt/absent value reads as an
 *  empty conversation rather than throwing into the widget's render. */
export function loadChat(widgetId: string | undefined): ChatMessage[] {
  if (!widgetId) return [];
  let raw: string | null;
  try {
    raw = localStorage.getItem(chatStorageKey(widgetId));
  } catch (e) {
    logger.error('ai-chat', `read failed: ${String(e)}`);
    return [];
  }
  if (!raw) return [];
  try {
    const parsed = asRecord(JSON.parse(raw));
    if (!parsed || parsed.version !== VERSION || !Array.isArray(parsed.messages)) {
      logger.warn('ai-chat', 'discarding transcript with an unknown schema');
      return [];
    }
    return parsed.messages.map(parseMessage).filter((m): m is ChatMessage => m !== null);
  } catch (e) {
    logger.warn('ai-chat', `discarding corrupt transcript: ${String(e)}`);
    return [];
  }
}

/** Persist the transcript (bounded to the newest messages). No widget id means
 *  no durable home (an Add-Widget preview), so the write is skipped. */
export function saveChat(widgetId: string | undefined, messages: ChatMessage[]): void {
  if (!widgetId) return;
  const data: StoredChat = { version: VERSION, messages: messages.slice(-MAX_STORED_MESSAGES) };
  try {
    writeShared(chatStorageKey(widgetId), JSON.stringify(data));
  } catch (e) {
    logger.error('ai-chat', `write failed: ${String(e)}`);
  }
}

/** Observe transcript writes from other windows (pop-out ↔ desktop). Returns an
 *  unsubscribe function. */
export function watchChat(widgetId: string | undefined, fn: (messages: ChatMessage[]) => void): () => void {
  if (!widgetId) return () => { /* nothing to watch without an id */ };
  return onStorageKey(chatStorageKey(widgetId), () => fn(loadChat(widgetId)));
}
