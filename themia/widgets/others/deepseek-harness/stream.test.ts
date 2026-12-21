import { describe, expect, it } from 'vitest';
import { parseDshLine } from './stream.ts';

describe('dsh JSONL protocol', () => {
  it('S-03 keeps the session id for the next turn', () => {
    expect(parseDshLine(JSON.stringify({ type: 'session', sessionId: 's-1', cwd: 'C:/work' })))
      .toEqual({ kind: 'session', sessionId: 's-1' });
  });

  it('S-03 maps committed text and reasoning to conversation content', () => {
    expect(parseDshLine(JSON.stringify({ type: 'text', text: '已修复登录问题' })))
      .toEqual({ kind: 'text', text: '已修复登录问题' });
    expect(parseDshLine(JSON.stringify({ type: 'thinking', text: '先看测试' })))
      .toEqual({ kind: 'thinking', text: '先看测试' });
  });

  it('S-04 pairs tool calls and results by callId', () => {
    expect(parseDshLine(JSON.stringify({
      type: 'tool_call', callId: 'c1', tool: 'bash', input: { command: 'npm test' },
    }))).toEqual({ kind: 'tool_call', callId: 'c1', tool: 'bash', summary: 'npm test' });

    expect(parseDshLine(JSON.stringify({
      type: 'tool_result', callId: 'c1', status: 'completed', result: '12 passed',
    }))).toEqual({ kind: 'tool_result', callId: 'c1', isError: false, summary: '12 passed' });
  });

  it('S-04 reports a failed tool result as an error step', () => {
    expect(parseDshLine(JSON.stringify({
      type: 'tool_result', callId: 'c2', status: 'error', result: 'exit 1',
    }))).toEqual({ kind: 'tool_result', callId: 'c2', isError: true, summary: 'exit 1' });
  });

  it('S-04 takes the final answer verbatim', () => {
    expect(parseDshLine(JSON.stringify({ type: 'final', sessionId: 's-1', reason: null, text: '完成。' })))
      .toEqual({ kind: 'final', sessionId: 's-1', text: '完成。' });
  });

  it('S-03 surfaces a task error without inventing an answer', () => {
    expect(parseDshLine(JSON.stringify({ type: 'error', message: 'DEEPSEEK_API_KEY is not set' })))
      .toEqual({ kind: 'error', text: 'DEEPSEEK_API_KEY is not set' });
  });

  it('S-03 ignores progress, terminal noise and malformed lines', () => {
    expect(parseDshLine(JSON.stringify({ type: 'status', phase: 'turn_start', turn: 1 }))).toBeNull();
    expect(parseDshLine('dsh: reasoning: thinking out loud')).toBeNull();
    expect(parseDshLine('{broken json')).toBeNull();
    expect(parseDshLine(JSON.stringify({ type: 'text' }))).toBeNull();
  });
});
