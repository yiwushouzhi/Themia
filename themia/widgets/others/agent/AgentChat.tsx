import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { listen } from '@tauri-apps/api/event';
import { Bot, Check, Copy, Send, Settings2, Square, SquarePlus } from 'lucide-solid';
import { invoke, isDemo } from '../../../src/demo/invoke.ts';
import { logger } from '../../../src/debugLog.ts';
import { t } from '../../../src/i18n.ts';
import type { AgentProvider, AgentRunResult } from '../../../src/ipc.ts';
import WidgetHeader from '../../../src/components/WidgetHeader.tsx';
import type { HeaderMode } from '../../../src/widgets/registry.tsx';
import { parseAgentLine } from './protocol.ts';
import {
  loadAgentChat,
  saveAgentChat,
  watchAgentChat,
  type AgentChatMessage,
} from './store.ts';
import './AgentChat.css';

interface AgentOutputPayload {
  runId: string;
  stream: string;
  line: string;
}

interface ToolStep {
  id: string;
  name: string;
  summary: string;
  status: 'running' | 'done' | 'error';
}

export interface AgentChatProps {
  provider: AgentProvider;
  cliPath?: string;
  workingDir?: string;
  model?: string;
  timeoutSecs?: number;
  headerMode?: HeaderMode;
  label?: string;
  _widgetId?: string;
  _onConfigure?: () => void;
}

function messageId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export default function AgentChat(props: AgentChatProps) {
  const widgetId = props._widgetId ?? '';
  const initial = loadAgentChat(widgetId, props.provider);
  const [messages, setMessages] = createSignal<AgentChatMessage[]>(initial.messages);
  const [sessionId, setSessionId] = createSignal(initial.sessionId ?? '');
  const [sessionCwd, setSessionCwd] = createSignal(initial.sessionCwd ?? '');
  const [draft, setDraft] = createSignal('');
  const [running, setRunning] = createSignal(false);
  const [stopping, setStopping] = createSignal(false);
  const [activity, setActivity] = createSignal('');
  const [tools, setTools] = createSignal<ToolStep[]>([]);
  const [copiedId, setCopiedId] = createSignal('');
  let listEl: HTMLDivElement | undefined;
  let activeRunId = '';
  let runToken = 0;
  let unlisten: (() => void) | undefined;
  let activeAssistantId = '';
  let currentReasoning = '';
  let sawAssistantText = false;
  let eventFinalText = '';

  const cwd = () => (props.workingDir ?? '').trim();
  const title = () => props.label || t(`widget.${props.provider}.label`);
  const program = () => (props.cliPath ?? '').trim() || (props.provider === 'trae' ? 'traecli' : 'dsh');

  function persist(): void {
    saveAgentChat(widgetId, props.provider, {
      messages: messages(),
      ...(sessionId() ? { sessionId: sessionId() } : {}),
      sessionCwd: sessionCwd(),
    });
  }

  function appendMessage(role: AgentChatMessage['role'], content: string, reasoning = ''): string {
    const id = messageId();
    setMessages(prev => [...prev, {
      id,
      role,
      content,
      at: Date.now(),
      ...(reasoning ? { reasoning } : {}),
    }].slice(-100));
    return id;
  }

  function updateAssistant(id: string, content: string, append: boolean): void {
    setMessages(prev => prev.map(message => message.id === id
      ? { ...message, content: append ? message.content + content : content }
      : message));
  }

  function appendError(content: string): void {
    if (!content.trim()) return;
    appendMessage('assistant', content.trim());
  }

  function updateSession(id: string | undefined): void {
    if (!id) return;
    setSessionId(id);
    setSessionCwd(cwd());
  }

  function handleLine(line: string): void {
    const event = parseAgentLine(props.provider, line);
    if (!event) return;
    switch (event.kind) {
      case 'session':
        updateSession(event.sessionId);
        break;
      case 'text': {
        sawAssistantText = true;
        if (event.mode === 'delta' && activeAssistantId) {
          updateAssistant(activeAssistantId, event.text, true);
        } else {
          activeAssistantId = appendMessage('assistant', event.text, currentReasoning);
          currentReasoning = '';
        }
        break;
      }
      case 'thinking':
        currentReasoning += event.text;
        if (activeAssistantId) {
          setMessages(prev => prev.map(message => message.id === activeAssistantId
            ? { ...message, reasoning: currentReasoning }
            : message));
        }
        break;
      case 'tool_call':
        setTools(prev => [...prev, {
          id: messageId(), name: event.name, summary: event.summary, status: 'running' as const,
        }].slice(-40));
        setActivity(event.name);
        break;
      case 'tool_result': {
        const existing = tools().slice().reverse().find(step => step.name === event.name && step.status === 'running');
        if (existing) {
          setTools(prev => prev.map(step => step.id === existing.id ? {
            ...step,
            summary: event.summary || step.summary,
            status: (event.isError ? 'error' : 'done') as ToolStep['status'],
          } : step));
        } else {
          setTools(prev => [...prev, {
            id: messageId(), name: event.name, summary: event.summary,
            status: (event.isError ? 'error' : 'done') as ToolStep['status'],
          }].slice(-40));
        }
        break;
      }
      case 'status':
        setActivity(event.text);
        break;
      case 'final':
        eventFinalText = event.text;
        updateSession(event.sessionId);
        break;
      case 'error':
        appendError(event.text);
        break;
    }
  }

  function detachListener(): void {
    unlisten?.();
    unlisten = undefined;
  }

  function attachListener(runId: string): void {
    detachListener();
    if (isDemo()) return;
    let disposed = false;
    let nativeUnlisten: (() => void) | undefined;
    const cleanup = () => {
      disposed = true;
      nativeUnlisten?.();
      nativeUnlisten = undefined;
    };
    unlisten = cleanup;
    void listen<AgentOutputPayload>('agent-output', event => {
      if (event.payload.runId === runId && event.payload.stream === 'stdout') {
        handleLine(event.payload.line);
      }
    }).then(fn => {
      if (disposed) fn();
      else nativeUnlisten = fn;
    }).catch(error => logger.error('agent', `could not listen for agent events: ${error}`));
  }

  function finishWithResult(result: AgentRunResult): void {
    const finalText = (result.finalText ?? eventFinalText).trim();
    if (finalText) {
      if (sawAssistantText && activeAssistantId) {
        const current = messages().find(message => message.id === activeAssistantId);
        if (current && current.content.trim() !== finalText) {
          updateAssistant(activeAssistantId, finalText, false);
        }
      } else {
        activeAssistantId = appendMessage('assistant', finalText, currentReasoning);
        currentReasoning = '';
      }
    }

    if (result.timedOut) {
      appendError(t('agent.error.timeout'));
    } else if (!result.success && !result.cancelled) {
      const detail = result.stderr.trim();
      appendError(detail || t('agent.error.exit', { code: result.exitCode ?? '?' }));
    }
    if (result.cancelled) setActivity(t('agent.stopped'));
    else if (result.success) setActivity('');
  }

  async function submit(event?: Event): Promise<void> {
    event?.preventDefault();
    const prompt = draft().trim();
    if (!prompt || running() || !cwd()) return;
    const runId = messageId();
    const token = ++runToken;
    activeRunId = runId;
    activeAssistantId = '';
    currentReasoning = '';
    sawAssistantText = false;
    eventFinalText = '';
    setDraft('');
    setTools([]);
    setActivity(t('agent.starting'));
    setStopping(false);
    setRunning(true);
    appendMessage('user', prompt);
    persist();
    attachListener(runId);

    // A saved session belongs to its original workspace. Changing directories
    // starts a new task instead of resuming unrelated filesystem context.
    const resumeId = sessionId() && sessionCwd() === cwd() ? sessionId() : undefined;
    try {
      const result = await invoke('agent_run', {
        runId,
        provider: props.provider,
        program: program(),
        prompt,
        cwd: cwd(),
        model: props.provider === 'trae' ? (props.model ?? '').trim() || undefined : undefined,
        sessionId: resumeId,
        timeoutSecs: props.timeoutSecs ?? 900,
      });
      if (token === runToken) finishWithResult(result);
    } catch (error) {
      if (token === runToken) {
        appendError(String(error));
        logger.error('agent', `${props.provider} task failed: ${error}`);
      }
    } finally {
      if (token === runToken) {
        detachListener();
        activeRunId = '';
        setRunning(false);
        setStopping(false);
        persist();
      }
    }
  }

  async function stop(): Promise<void> {
    if (!activeRunId || stopping()) return;
    setStopping(true);
    setActivity(t('agent.stopping'));
    try {
      await invoke('agent_cancel', { runId: activeRunId });
    } catch (error) {
      setStopping(false);
      appendError(t('agent.error.stop', { error: String(error) }));
    }
  }

  function newChat(): void {
    if (running() && !window.confirm(t('agent.confirmNew'))) return;
    const oldRun = activeRunId;
    ++runToken;
    activeRunId = '';
    detachListener();
    setRunning(false);
    setStopping(false);
    setMessages([]);
    setSessionId('');
    setSessionCwd('');
    setTools([]);
    setActivity('');
    activeAssistantId = '';
    currentReasoning = '';
    persist();
    if (oldRun) {
      void invoke('agent_cancel', { runId: oldRun }).catch(error => {
        logger.error('agent', `could not cancel previous task: ${error}`);
      });
    }
  }

  async function copyMessage(message: AgentChatMessage): Promise<void> {
    try {
      await invoke('clipboard_set', { text: message.content });
      setCopiedId(message.id);
      window.setTimeout(() => setCopiedId(current => current === message.id ? '' : current), 1500);
    } catch (error) {
      logger.error('agent', `clipboard_set failed: ${error}`);
    }
  }

  function keyDown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void submit();
    }
  }

  createEffect(() => {
    messages();
    requestAnimationFrame(() => {
      if (listEl) listEl.scrollTop = listEl.scrollHeight;
    });
  });

  const unwatch = watchAgentChat(widgetId, props.provider, state => {
    if (running()) return;
    setMessages(state.messages);
    setSessionId(state.sessionId ?? '');
    setSessionCwd(state.sessionCwd ?? '');
  });
  onCleanup(() => {
    unwatch();
    ++runToken;
    detachListener();
    const runId = activeRunId;
    if (runId) {
      void invoke('agent_cancel', { runId }).catch(error => {
        logger.error('agent', `could not cancel task during cleanup: ${error}`);
      });
    }
  });

  const actionButtons = <>
    <button class="agent-chat-icon" type="button" title={t('agent.newChat')} onClick={newChat}>
      <SquarePlus size={13} strokeWidth={1.5} />
    </button>
    <Show when={props._onConfigure}>
      <button class="agent-chat-icon" type="button" title={t('common.settings')} onClick={() => props._onConfigure?.()}>
        <Settings2 size={13} strokeWidth={1.5} />
      </button>
    </Show>
  </>;

  return (
    <div class="agent-chat-widget">
      <WidgetHeader
        mode={props.headerMode ?? 'normal'}
        icon={Bot}
        title={title()}
        actions={actionButtons}
      />
      <Show when={props.headerMode === 'none'}>
        <div class="agent-chat-mini-toolbar">
          <span>{title()}</span>
          <div>{actionButtons}</div>
        </div>
      </Show>

      <Show
        when={cwd()}
        fallback={
          <div class="agent-chat-setup">
            <Bot size={28} strokeWidth={1.25} />
            <strong>{title()}</strong>
            <p>{t(`agent.setup.${props.provider}`)}</p>
            <button type="button" onClick={() => props._onConfigure?.()}>{t('agent.setup.configure')}</button>
          </div>
        }
      >
        <div class="agent-chat-body">
          <div class="agent-chat-messages" ref={listEl}>
            <Show
              when={messages().length || tools().length || running()}
              fallback={
                <div class="agent-chat-empty">
                  <strong>{t('agent.empty.title')}</strong>
                  <span>{t(`agent.empty.${props.provider}`)}</span>
                  <button type="button" onClick={() => setDraft(t('agent.example'))}>{t('agent.example')}</button>
                </div>
              }
            >
              <For each={messages()}>{message => (
                <div class={`agent-chat-message agent-chat-message--${message.role}`}>
                  <div class="agent-chat-bubble">
                    <Show when={message.reasoning}>
                      <details class="agent-chat-reasoning">
                        <summary>{t('agent.reasoning')}</summary>
                        <div>{message.reasoning}</div>
                      </details>
                    </Show>
                    <div class="agent-chat-text">{message.content}</div>
                  </div>
                  <Show when={message.role === 'assistant'}>
                    <button class="agent-chat-copy" type="button" title={t('common.copy')} onClick={() => void copyMessage(message)}>
                      <Show when={copiedId() === message.id} fallback={<Copy size={11} strokeWidth={1.5} />}>
                        <Check size={11} strokeWidth={1.5} />
                      </Show>
                    </button>
                  </Show>
                </div>
              )}</For>

              <Show when={tools().length}>
                <details class="agent-chat-tools" open={running()}>
                  <summary>{t('agent.tools', { count: tools().length })}</summary>
                  <For each={tools()}>{step => (
                    <div class={`agent-chat-tool agent-chat-tool--${step.status}`}>
                      <span class="agent-chat-tool-dot" />
                      <strong>{step.name}</strong>
                      <span>{step.summary}</span>
                    </div>
                  )}</For>
                </details>
              </Show>
              <Show when={running()}>
                <div class="agent-chat-running">
                  <span class="agent-chat-spinner" />
                  <span>{activity() || t('agent.working')}</span>
                </div>
              </Show>
            </Show>
          </div>

          <form class="agent-chat-form" onSubmit={event => void submit(event)}>
            <textarea
              class="agent-chat-input"
              value={draft()}
              rows={1}
              placeholder={t('agent.placeholder')}
              aria-label={t('agent.placeholder')}
              onInput={event => setDraft(event.currentTarget.value)}
              onKeyDown={keyDown}
              disabled={running()}
              spellcheck={false}
            />
            <Show
              when={running()}
              fallback={
                <button class="agent-chat-send" type="submit" disabled={!draft().trim()} title={t('agent.send')}>
                  <Send size={14} strokeWidth={1.5} />
                </button>
              }
            >
              <button class="agent-chat-send agent-chat-stop" type="button" disabled={stopping()} title={t('agent.stop')} onClick={() => void stop()}>
                <Square size={13} strokeWidth={1.5} />
              </button>
            </Show>
          </form>
        </div>
      </Show>
    </div>
  );
}
