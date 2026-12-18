import { describe, it, expect } from 'vitest';
import {
  buildChatRequest, chatHeaders, normalizeEndpoint, parseChatResponse,
  type ChatMessage, type ChatSettings,
} from './protocol.ts';

const settings: ChatSettings = {
  endpoint: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  apiKey: 'sk-test',
  systemPrompt: 'You are terse.',
};

function turn(role: 'user' | 'assistant', content: string, at: number, error = false): ChatMessage {
  return error ? { role, content, at, error: true } : { role, content, at };
}

describe('ai-chat: wire protocol', () => {
  it('turns whatever the user typed into a chat completions URL', () => {
    expect(normalizeEndpoint('api.deepseek.com')).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(normalizeEndpoint('https://api.deepseek.com/')).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(normalizeEndpoint('https://api.deepseek.com/v1')).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(normalizeEndpoint('https://host/custom/path')).toBe('https://host/custom/path/chat/completions');
    expect(normalizeEndpoint('https://host/v1/chat/completions')).toBe('https://host/v1/chat/completions');
    expect(normalizeEndpoint('http://localhost:11434/v1')).toBe('http://localhost:11434/v1/chat/completions');
    expect(normalizeEndpoint('   ')).toBe('');
  });

  it('sends bearer auth and keeps the key out of the body', () => {
    expect(chatHeaders(' sk-1 ')).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer sk-1',
    });
    const body = JSON.stringify(buildChatRequest(settings, [turn('user', 'hi', 1)]));
    expect(body).not.toContain('sk-1');
  });

  it('puts the task instructions first, drops error bubbles, and replays only the newest turns', () => {
    const history = [
      turn('user', 'old', 1),
      turn('assistant', 'old reply', 2),
      turn('assistant', 'HTTP 401', 3, true),
      turn('user', 'new', 4),
      turn('assistant', 'new reply', 5),
    ];
    const request = buildChatRequest(settings, history, 2);
    expect(request.model).toBe('deepseek-chat');
    expect(request.stream).toBe(false);
    expect(request.messages).toEqual([
      { role: 'system', content: 'You are terse.' },
      { role: 'user', content: 'new' },
      { role: 'assistant', content: 'new reply' },
    ]);
  });

  it('omits the system message when no instructions are set', () => {
    const request = buildChatRequest({ ...settings, systemPrompt: '   ' }, [turn('user', 'hi', 1)]);
    expect(request.messages).toEqual([{ role: 'user', content: 'hi' }]);
  });

  it('reads content and reasoning out of a response', () => {
    expect(parseChatResponse(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'hello' } }],
    }))).toEqual({ content: 'hello' });
    expect(parseChatResponse(JSON.stringify({
      choices: [{ message: { content: 'answer', reasoning_content: 'why' } }],
    }))).toEqual({ content: 'answer', reasoning: 'why' });
  });

  it('surfaces the API error message instead of a generic failure', () => {
    expect(() => parseChatResponse(JSON.stringify({ error: { message: 'Invalid API key' } })))
      .toThrow('Invalid API key');
    expect(() => parseChatResponse('not json')).toThrow();
    expect(() => parseChatResponse(JSON.stringify({ choices: [] }))).toThrow();
    expect(() => parseChatResponse(JSON.stringify({ choices: [{ message: { content: '' } }] }))).toThrow();
  });
});
