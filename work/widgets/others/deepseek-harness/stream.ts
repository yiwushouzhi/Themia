// JSONL protocol of `dsh --profile headless --json`.
//
// One event per line on stdout (see packages/bundle/headless/src/json-stream.ts
// in the DeepSeek Harness repository). stderr carries reasoning deltas and
// fatal errors, never conversation content, so only stdout is parsed here.

export type DshEvent =
  | { kind: 'session'; sessionId: string }
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool_call'; callId: string; tool: string; summary: string }
  | { kind: 'tool_result'; callId: string; isError: boolean; summary: string }
  | { kind: 'final'; sessionId?: string; text: string }
  | { kind: 'error'; text: string };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

const SUMMARY_KEYS = ['command', 'cmd', 'path', 'file_path', 'query', 'pattern', 'url', 'description', 'prompt'] as const;

/** One-line human summary of a tool call's arguments, never the whole payload. */
function summarize(input: unknown): string {
  if (typeof input === 'string') return input.slice(0, 300);
  const args = record(input);
  if (!args) return '';
  for (const key of SUMMARY_KEYS) {
    const hit = text(args[key]);
    if (hit) return hit.slice(0, 300);
  }
  try {
    return JSON.stringify(args).slice(0, 300);
  } catch {
    return '';
  }
}

/** Parse one stdout line. Anything that is not a well-formed event yields null:
 *  a partial write or a future event type must never surface as an answer. */
export function parseDshLine(line: string): DshEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  const event = record(value);
  if (!event) return null;

  switch (event.type) {
    case 'session': {
      const sessionId = text(event.sessionId);
      return sessionId ? { kind: 'session', sessionId } : null;
    }
    case 'text': {
      const body = text(event.text);
      return body ? { kind: 'text', text: body } : null;
    }
    case 'thinking': {
      const body = text(event.text);
      return body ? { kind: 'thinking', text: body } : null;
    }
    case 'tool_call': {
      const callId = text(event.callId) ?? '';
      return {
        kind: 'tool_call',
        callId,
        tool: text(event.tool) ?? 'tool',
        summary: summarize(event.input),
      };
    }
    case 'tool_result': {
      const callId = text(event.callId) ?? '';
      return {
        kind: 'tool_result',
        callId,
        isError: event.status === 'error' || event.error !== undefined,
        summary: text(event.result)?.slice(0, 300) ?? '',
      };
    }
    case 'final': {
      // `text` is the lossless terminal answer; an empty run is not an answer.
      const body = typeof event.text === 'string' ? event.text : '';
      const sessionId = text(event.sessionId);
      return { kind: 'final', text: body, ...(sessionId ? { sessionId } : {}) };
    }
    case 'error': {
      const message = text(event.message) ?? 'DeepSeek Harness 任务失败';
      return { kind: 'error', text: message };
    }
    default:
      // `status` events (turn/step boundaries) carry progress but no content.
      return null;
  }
}
