import type { AgentProvider } from '../../../src/ipc.ts';

export type AgentStreamEvent =
  | { kind: 'session'; sessionId: string }
  | { kind: 'text'; text: string; mode: 'append' | 'delta' }
  | { kind: 'thinking'; text: string; mode: 'append' | 'delta' }
  | { kind: 'tool_call'; name: string; summary: string }
  | { kind: 'tool_result'; name: string; summary: string; isError: boolean }
  | { kind: 'status'; text: string }
  | { kind: 'final'; text: string; sessionId?: string }
  | { kind: 'error'; text: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function nested(value: unknown, key: string): unknown {
  return asRecord(value)?.[key];
}

function textValue(value: unknown, depth = 0): string | undefined {
  if (depth > 4) return undefined;
  const direct = nonEmpty(value);
  if (direct) return direct;
  if (Array.isArray(value)) {
    const parts = value.map(item => textValue(item, depth + 1)).filter((v): v is string => !!v);
    return parts.length ? parts.join('') : undefined;
  }
  const record = asRecord(value);
  if (!record) return undefined;
  // Anthropic-style content blocks and OpenAI-style message objects both occur
  // in agent JSONL streams. Only descend through known text-bearing keys so an
  // arbitrary tool argument never becomes an assistant message.
  for (const key of ['text', 'content', 'answer', 'response', 'delta', 'message', 'result', 'output']) {
    if (key in record) {
      const text = textValue(record[key], depth + 1);
      if (text) return text;
    }
  }
  return undefined;
}

function sessionValue(record: Record<string, unknown>): string | undefined {
  for (const key of ['sessionId', 'session_id', 'conversationId', 'conversation_id']) {
    const value = nonEmpty(record[key]);
    if (value) return value;
  }
  return nonEmpty(nested(record.session, 'sessionId'))
    ?? nonEmpty(nested(record.session, 'id'))
    ?? nonEmpty(nested(record.session, 'session_id'));
}

function eventType(record: Record<string, unknown>): string {
  return (nonEmpty(record.type) ?? nonEmpty(record.event) ?? nonEmpty(record.kind) ?? '')
    .toLowerCase()
    .replace(/[\s_-]+/g, '/');
}

function toolName(record: Record<string, unknown>): string {
  return nonEmpty(record.name)
    ?? nonEmpty(record.tool_name)
    ?? nonEmpty(nested(record.tool, 'name'))
    ?? nonEmpty(nested(record.call, 'name'))
    ?? 'tool';
}

function toolSummary(record: Record<string, unknown>): string {
  const summary = nonEmpty(record.summary)
    ?? nonEmpty(record.description)
    ?? nonEmpty(record.command)
    ?? nonEmpty(nested(record.input, 'command'))
    ?? nonEmpty(nested(record.arguments, 'command'));
  if (summary) return summary.slice(0, 500);
  const raw = nonEmpty(record.input) ?? nonEmpty(record.arguments) ?? nonEmpty(record.result) ?? '';
  return raw.slice(0, 500);
}

function parseDsh(record: Record<string, unknown>, type: string): AgentStreamEvent | null {
  const sessionId = sessionValue(record);
  switch (type) {
    case 'session':
      return sessionId ? { kind: 'session', sessionId } : null;
    case 'text': {
      const text = textValue(record);
      return text ? { kind: 'text', text, mode: 'append' } : null;
    }
    case 'thinking': {
      const text = textValue(record);
      return text ? { kind: 'thinking', text, mode: 'append' } : null;
    }
    case 'tool/call':
      return { kind: 'tool_call', name: toolName(record), summary: toolSummary(record) };
    case 'tool/result':
      return {
        kind: 'tool_result',
        name: toolName(record),
        summary: toolSummary(record),
        isError: record.error !== undefined && record.error !== null,
      };
    case 'status': {
      const text = nonEmpty(record.status) ?? nonEmpty(record.message) ?? textValue(record);
      return text ? { kind: 'status', text } : null;
    }
    case 'final': {
      const text = textValue(record) ?? '';
      return { kind: 'final', text, ...(sessionId ? { sessionId } : {}) };
    }
    case 'error': {
      const text = nonEmpty(record.message) ?? textValue(record.error) ?? textValue(record) ?? 'Agent task failed';
      return { kind: 'error', text };
    }
    default:
      return null;
  }
}

/** TRAE's JSONL has evolved between CLI 1.x and 2.x. The final answer is always
 * recovered independently through --output-last-message; this tolerant mapping
 * is for live presentation only and deliberately ignores unknown event shapes. */
function parseTrae(record: Record<string, unknown>, type: string): AgentStreamEvent | null {
  const sessionId = sessionValue(record);
  const subtype = nonEmpty(record.subtype)?.toLowerCase();
  if (sessionId && (
    type === 'session'
    || type === 'init'
    || type.includes('session')
    || type.includes('conversation')
    || subtype === 'init'
  )) {
    return { kind: 'session', sessionId };
  }
  if (type.includes('error') || type.includes('failed')) {
    return { kind: 'error', text: textValue(record.error) ?? textValue(record) ?? 'TRAE task failed' };
  }
  if (type.includes('tool')) {
    if (type.includes('result') || type.includes('end') || type.includes('complete')) {
      return {
        kind: 'tool_result',
        name: toolName(record),
        summary: toolSummary(record),
        isError: record.error !== undefined && record.error !== null,
      };
    }
    if (type.includes('call') || type.includes('start') || type.includes('use')) {
      return { kind: 'tool_call', name: toolName(record), summary: toolSummary(record) };
    }
  }
  if (type.includes('thinking') || type.includes('reasoning')) {
    const text = textValue(record);
    return text
      ? { kind: 'thinking', text, mode: type.includes('delta') || 'delta' in record ? 'delta' : 'append' }
      : null;
  }
  if (type === 'final' || type === 'result' || type === 'done' || type.includes('complete')) {
    return { kind: 'final', text: textValue(record) ?? '', ...(sessionId ? { sessionId } : {}) };
  }
  if (type.includes('user') || type.includes('system') || type.includes('prompt')) return null;
  if (type.includes('assistant') || type.includes('message') || type.includes('text') || type.includes('delta')) {
    const text = textValue(record);
    return text
      ? { kind: 'text', text, mode: type.includes('delta') || 'delta' in record ? 'delta' : 'append' }
      : null;
  }
  if (type === 'status') {
    const text = nonEmpty(record.status) ?? nonEmpty(record.message);
    return text ? { kind: 'status', text } : null;
  }
  return null;
}

/** Parse one stdout line. Non-JSON diagnostics are intentionally discarded:
 * they belong in the process log, never in the natural-language conversation. */
export function parseAgentLine(provider: AgentProvider, line: string): AgentStreamEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  const record = asRecord(value);
  if (!record) return null;
  const type = eventType(record);
  if (!type) return null;
  return provider === 'deepseekHarness' ? parseDsh(record, type) : parseTrae(record, type);
}
