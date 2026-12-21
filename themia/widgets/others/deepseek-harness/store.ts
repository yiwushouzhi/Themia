// Per-widget conversation persistence for the DeepSeek Harness widget.
// Schema-validated on read: a corrupt entry becomes an empty conversation and a
// loud log, never a half-built one.

import { logger } from '../../../src/debugLog.ts';
import { onStorageKey, writeShared } from '../../../src/sync.ts';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  at: number;
}

export interface ChatState {
  sessionId?: string;
  /** Workspace the session was created in; a different folder starts fresh. */
  sessionCwd?: string;
  messages: ChatMessage[];
}

interface ChatDisk extends ChatState {
  version: 1;
}

const MAX_MESSAGES = 100;
const MAX_TEXT = 100_000;
const EMPTY: ChatState = { messages: [] };

export function chatStorageKey(id: string): string {
  return `themia-dsh-chat:${id}`;
}

function isMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== 'object') return false;
  const m = value as Partial<ChatMessage>;
  return typeof m.id === 'string'
    && (m.role === 'user' || m.role === 'assistant')
    && typeof m.content === 'string'
    && m.content.length <= MAX_TEXT
    && (m.reasoning === undefined || (typeof m.reasoning === 'string' && m.reasoning.length <= MAX_TEXT))
    && typeof m.at === 'number'
    && Number.isFinite(m.at);
}

export function loadChat(id: string): ChatState {
  if (!id) return EMPTY;
  let raw: string | null;
  try {
    raw = localStorage.getItem(chatStorageKey(id));
  } catch (e) {
    logger.error('dsh', `could not read saved conversation: ${e}`);
    return EMPTY;
  }
  if (!raw) return EMPTY;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    logger.error('dsh', `saved conversation is not valid JSON: ${e}`);
    return EMPTY;
  }
  const disk = parsed as Partial<ChatDisk> | null;
  if (!disk || disk.version !== 1 || !Array.isArray(disk.messages)) {
    logger.error('dsh', 'saved conversation has an unsupported shape; starting empty');
    return EMPTY;
  }
  const messages = disk.messages.filter(isMessage);
  if (messages.length !== disk.messages.length) {
    logger.error('dsh', 'dropped malformed messages from the saved conversation');
  }
  return {
    messages: messages.slice(-MAX_MESSAGES),
    ...(typeof disk.sessionId === 'string' && disk.sessionId ? { sessionId: disk.sessionId } : {}),
    ...(typeof disk.sessionCwd === 'string' ? { sessionCwd: disk.sessionCwd } : {}),
  };
}

export function saveChat(id: string, state: ChatState): void {
  if (!id) return;
  const disk: ChatDisk = {
    version: 1,
    sessionId: state.sessionId,
    sessionCwd: state.sessionCwd,
    messages: state.messages.slice(-MAX_MESSAGES),
  };
  writeShared(chatStorageKey(id), JSON.stringify(disk));
}

/** Re-read when another window (pop-out) writes the same conversation. */
export function watchChat(id: string, onChange: (state: ChatState) => void): () => void {
  if (!id) return () => {};
  return onStorageKey(chatStorageKey(id), () => onChange(loadChat(id)));
}
