import { describe, expect, it } from 'vitest';
import { parseAgentLine } from './protocol.ts';

describe('DeepSeek Harness JSONL protocol', () => {
  it('S-03 parses the session needed for the next natural-language turn', () => {
    expect(parseAgentLine('deepseekHarness', JSON.stringify({ type: 'session', sessionId: 'abc' })))
      .toEqual({ kind: 'session', sessionId: 'abc' });
  });

  it('S-03 maps committed text and thinking to conversation content', () => {
    expect(parseAgentLine('deepseekHarness', JSON.stringify({ type: 'text', text: '已完成修复' })))
      .toEqual({ kind: 'text', text: '已完成修复', mode: 'append' });
    expect(parseAgentLine('deepseekHarness', JSON.stringify({ type: 'thinking', content: '先运行测试' })))
      .toEqual({ kind: 'thinking', text: '先运行测试', mode: 'append' });
  });

  it('S-03 maps tool activity and exact final answer', () => {
    expect(parseAgentLine('deepseekHarness', JSON.stringify({ type: 'tool_call', name: 'bash', input: 'npm test' })))
      .toEqual({ kind: 'tool_call', name: 'bash', summary: 'npm test' });
    expect(parseAgentLine('deepseekHarness', JSON.stringify({ type: 'final', sessionId: 'abc', text: '测试已通过' })))
      .toEqual({ kind: 'final', sessionId: 'abc', text: '测试已通过' });
  });

  it('S-03 never turns terminal noise into an assistant answer', () => {
    expect(parseAgentLine('deepseekHarness', 'ProcessMonitor constructor')).toBeNull();
    expect(parseAgentLine('deepseekHarness', '{broken json')).toBeNull();
  });
});

describe('TRAE CLI JSONL protocol', () => {
  it('S-03 accepts camelCase session and final result forms', () => {
    expect(parseAgentLine('trae', JSON.stringify({ type: 'session_start', session_id: 'trae-1' })))
      .toEqual({ kind: 'session', sessionId: 'trae-1' });
    expect(parseAgentLine('trae', JSON.stringify({ type: 'system', subtype: 'init', session_id: 'trae-init' })))
      .toEqual({ kind: 'session', sessionId: 'trae-init' });
    expect(parseAgentLine('trae', JSON.stringify({ type: 'result', result: '任务完成', sessionId: 'trae-1' })))
      .toEqual({ kind: 'final', text: '任务完成', sessionId: 'trae-1' });
  });

  it('S-03 marks assistant deltas separately from committed messages', () => {
    expect(parseAgentLine('trae', JSON.stringify({ type: 'assistant.delta', delta: '正在' })))
      .toEqual({ kind: 'text', text: '正在', mode: 'delta' });
  });

  it('S-03 hides user echoes and reports task errors', () => {
    expect(parseAgentLine('trae', JSON.stringify({ type: 'user.message', content: 'secret prompt' }))).toBeNull();
    expect(parseAgentLine('trae', JSON.stringify({ type: 'error', message: 'not logged in' })))
      .toEqual({ kind: 'error', text: 'not logged in' });
  });
});
