import { logger } from '../../../src/debugLog.ts';
import { onStorageKey, writeShared } from '../../../src/sync.ts';
import type { AgentProvider } from '../../../src/ipc.ts';

export interface AgentChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  at: number;
}

export interface AgentChatState {
  sessionId?: string;
  sessionCwd?: string;
  messages: AgentChatMessage[];
}

interface AgentChatDisk extends AgentChatState {
  version: 1;
  provider: AgentProvider;
}

const MAX_MESSAGES = 100;
const MAX_MESSAGE_CHARS = 100_000;
const EMPTY: AgentChatState = { messages: [] };

function storageKey(id: string, provider: AgentProvider): string {
  return `themia-agent-chat:${provider}:${id}`;
}

function validMessage(value: unknown): value is AgentChatMessage {
  if (!value || typeof value !== 'object') return false;
  const m = value as Partial<AgentChatMessage>;
  return typeof m.id === 'string'
    && (m.role === 'user' || m.role === 'assistant')
    && typeof m.content === 'string'
    && m.content.length <= MAX_MESSAGE_CHARS
    && (m.reasoning === undefined || (typeof m.reasoning === 'string' && m.reasoning.length <= MAX_MESSAGE_CHARS))
    && typeof m.at === 'number'
    && Number.isFinite(m.at);
}

export function loadAgentChat(id: string, provider: AgentProvider): AgentChatState {
  if (!id) return EMPTY;
  try {
    const raw = localStorage.getItem(storageKey(id, provider));
    if (!raw) return EMPTY;
    const value = JSON.parse(raw) as Partial<AgentChatDisk>;
    if (value.version !== 1 || value.provider !== provider || !Array.isArray(value.messages)) {
      logger.warn('agent', `discarded invalid saved conversation for ${provider}`);
      return EMPTY;
    }
    const messages = value.messages.filter(validMessage);
    if (messages.length !== value.messages.length) {
      logger.warn('agent', `discarded malformed messages in saved ${provider} conversation`);
    }
    return {
      messages: messages.slice(-MAX_MESSAGES),
      ...(typeof value.sessionId === 'string' && value.sessionId ? { sessionId: value.sessionId } : {}),
      ...(typeof value.sessionCwd === 'string' ? { sessionCwd: value.sessionCwd } : {}),
    };
  } catch (e) {
    logger.error('agent', `could not read saved ${provider} conversation: ${e}`);
    return EMPTY;
  }
}

export function saveAgentChat(id: string, provider: AgentProvider, state: AgentChatState): void {
  if (!id) return;
  const disk: AgentChatDisk = {
    version: 1,
    provider,
    sessionId: state.sessionId,
    sessionCwd: state.sessionCwd,
    messages: state.messages.slice(-MAX_MESSAGES),
  };
  writeShared(storageKey(id, provider), JSON.stringify(disk));
}

export function watchAgentChat(
  id: string,
  provider: AgentProvider,
  onChange: (state: AgentChatState) => void,
): () => void {
  if (!id) return () => {};
  return onStorageKey(storageKey(id, provider), () => onChange(loadAgentChat(id, provider)));
}
