import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { listen } from '@tauri-apps/api/event';
import { Bot, Check, Copy, Send, Settings2, Square, SquarePlus } from 'lucide-solid';
import { invoke, isDemo } from '../../../src/demo/invoke.ts';
import { logger } from '../../../src/debugLog.ts';
import { t } from '../../../src/i18n.ts';
import type { DshRunResult } from '../../../src/ipc.ts';
import WidgetHeader from '../../../src/components/WidgetHeader.tsx';
import type { HeaderMode } from '../../../src/widgets/registry.tsx';
import { parseDshLine } from './stream.ts';
import { loadChat, saveChat, watchChat, type ChatMessage } from './store.ts';
import './DeepSeekHarness.css';

interface DshOutputPayload {
  runId: string;
  stream: string;
  line: string;
}

interface ToolStep {
  id: string;
  callId: string;
  tool: string;
  summary: string;
  status: 'running' | 'done' | 'error';
}

export interface DeepSeekHarnessProps {
  cliPath?: string;
  workingDir?: string;
  timeoutSecs?: number;
  headerMode?: HeaderMode;
  label?: string;
  _widgetId?: string;
  _onConfigure?: () => void;
}

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export default function DeepSeekHarness(props: DeepSeekHarnessProps) {
  const widgetId = props._widgetId ?? '';
  const saved = loadChat(widgetId);
  const [messages, setMessages] = createSignal<ChatMessage[]>(saved.messages);
  const [sessionId, setSessionId] = createSignal(saved.sessionId ?? '');
  const [sessionCwd, setSessionCwd] = createSignal(saved.sessionCwd ?? '');
  const [draft, setDraft] = createSignal('');
  const [running, setRunning] = createSignal(false);
  const [stopping, setStopping] = createSignal(false);
  const [activity, setActivity] = createSignal('');
  const [tools, setTools] = createSignal<ToolStep[]>([]);
  const [copiedId, setCopiedId] = createSignal('');
  let listEl: HTMLDivElement | undefined;
  let activeRunId = '';
  let runToken = 0;
  // Non-reactive streaming accumulators: they change on every event and only
  // the derived messages above are rendered.
  let assistantId = '';
  let assistantText = '';
  let reasoning = '';
  let finalText = '';
  let detach: (() => void) | undefined;

  const workspace = () => (props.workingDir ?? '').trim();
  const program = () => (props.cliPath ?? '').trim() || 'dsh';
  const title = () => props.label || t('widget.deepseekHarness.label');

  function persist(): void {
    saveChat(widgetId, {
      messages: messages(),
      ...(sessionId() ? { sessionId: sessionId() } : {}),
      sessionCwd: sessionCwd(),
    });
  }

  function addMessage(role: ChatMessage['role'], content: string, why = ''): string {
    const id = newId();
    setMessages(prev => [...prev, {
      id,
      role,
      content,
      at: Date.now(),
      ...(why ? { reasoning: why } : {}),
    }].slice(-100));
    return id;
  }

  function patchMessage(id: string, patch: (m: ChatMessage) => ChatMessage): void {
    setMessages(prev => prev.map(m => (m.id === id ? patch(m) : m)));
  }

  function ensureAssistant(): string {
    if (!assistantId) {
      assistantId = addMessage('assistant', '');
    }
    return assistantId;
  }

  function onLine(line: string): void {
    const event = parseDshLine(line);
    if (!event) return;
    switch (event.kind) {
      case 'session':
        setSessionId(event.sessionId);
        setSessionCwd(workspace());
        break;
      case 'thinking':
        reasoning += (reasoning ? '\n' : '') + event.text;
        patchMessage(ensureAssistant(), m => ({ ...m, reasoning }));
        break;
      case 'text':
        assistantText += event.text;
        patchMessage(ensureAssistant(), m => ({ ...m, content: assistantText }));
        break;
      case 'tool_call':
        setTools(prev => [...prev, {
          id: newId(),
          callId: event.callId,
          tool: event.tool,
          summary: event.summary,
          status: 'running' as const,
        }].slice(-40));
        setActivity(event.tool);
        break;
      case 'tool_result': {
        const current = tools();
        let matched = false;
        const next = current.map(step => {
          if (!matched && step.callId === event.callId) {
            matched = true;
            return {
              ...step,
              summary: event.summary || step.summary,
              status: (event.isError ? 'error' : 'done') as ToolStep['status'],
            };
          }
          return step;
        });
        setTools(next);
        break;
      }
      case 'final':
        finalText = event.text;
        if (event.sessionId) {
          setSessionId(event.sessionId);
          setSessionCwd(workspace());
        }
        break;
      case 'error':
        addMessage('assistant', event.text);
        break;
    }
  }

  function listenForOutput(runId: string): void {
    detach?.();
    if (isDemo()) return;
    let closed = false;
    let stopNative: (() => void) | undefined;
    detach = () => {
      closed = true;
      stopNative?.();
      stopNative = undefined;
      detach = undefined;
    };
    void listen<DshOutputPayload>('dsh-output', event => {
      if (event.payload.runId === runId && event.payload.stream === 'stdout') {
        onLine(event.payload.line);
      }
    }).then(unlisten => {
      if (closed) unlisten();
      else stopNative = unlisten;
    }).catch(error => logger.error('dsh', `could not listen for task events: ${error}`));
  }

  function settle(result: DshRunResult): void {
    const answer = finalText.trim();
    if (answer) {
      // `final` is the lossless terminal answer: prefer it over streamed text,
      // which may include intermediate step messages.
      patchMessage(ensureAssistant(), m => ({ ...m, content: answer, ...(reasoning ? { reasoning } : {}) }));
    } else if (!assistantText.trim() && result.success) {
      // Demo mode answers without a process, so there is no `final` event.
      addMessage('assistant', isDemo() ? t('deepseekHarness.demoReply') : t('deepseekHarness.error.empty'));
    } else if (!assistantText.trim() && !result.cancelled) {
      addMessage('assistant', result.stderr.trim() || t('deepseekHarness.error.exit', { code: result.exitCode ?? '?' }));
    }
    if (result.timedOut) addMessage('assistant', t('deepseekHarness.error.timeout'));
    else if (result.cancelled) setActivity(t('deepseekHarness.stopped'));
    else setActivity('');
  }

  async function submit(e?: Event): Promise<void> {
    e?.preventDefault();
    const prompt = draft().trim();
    if (!prompt || running() || !workspace()) return;
    const runId = newId();
    const token = ++runToken;
    activeRunId = runId;
    assistantId = '';
    assistantText = '';
    reasoning = '';
    finalText = '';
    setDraft('');
    setTools([]);
    setActivity(t('deepseekHarness.starting'));
    setStopping(false);
    setRunning(true);
    addMessage('user', prompt);
    persist();
    listenForOutput(runId);

    // A saved session belongs to the folder it was created in; switching
    // folders starts a new conversation instead of resuming unrelated context.
    const resume = sessionId() && sessionCwd() === workspace() ? sessionId() : undefined;
    try {
      const result = await invoke('dsh_run', {
        runId,
        program: program(),
        prompt,
        cwd: workspace(),
        sessionId: resume || undefined,
        timeoutSecs: props.timeoutSecs ?? 900,
      });
      if (token === runToken) settle(result);
    } catch (error) {
      if (token === runToken) {
        addMessage('assistant', String(error));
        logger.error('dsh', `task failed: ${error}`);
      }
    } finally {
      if (token === runToken) {
        detach?.();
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
    setActivity(t('deepseekHarness.stopping'));
    try {
      await invoke('dsh_cancel', { runId: activeRunId });
    } catch (error) {
      setStopping(false);
      addMessage('assistant', t('deepseekHarness.error.stop', { error: String(error) }));
    }
  }

  function newChat(): void {
    if (running() && !window.confirm(t('deepseekHarness.confirmNew'))) return;
    const oldRun = activeRunId;
    ++runToken;
    activeRunId = '';
    detach?.();
    setRunning(false);
    setStopping(false);
    setMessages([]);
    setSessionId('');
    setSessionCwd('');
    setTools([]);
    setActivity('');
    assistantId = '';
    assistantText = '';
    reasoning = '';
    finalText = '';
    persist();
    if (oldRun) {
      void invoke('dsh_cancel', { runId: oldRun }).catch(error => {
        logger.error('dsh', `could not cancel the previous task: ${error}`);
      });
    }
  }

  async function copy(message: ChatMessage): Promise<void> {
    try {
      await invoke('clipboard_set', { text: message.content });
      setCopiedId(message.id);
      window.setTimeout(() => setCopiedId(id => (id === message.id ? '' : id)), 1500);
    } catch (error) {
      logger.error('dsh', `clipboard_set failed: ${error}`);
    }
  }

  function onKeyDown(e: KeyboardEvent): void {
    // `isComposing` covers IME input; keyCode 229 covers older WebView2 builds.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      void submit();
    }
  }

  createEffect(() => {
    messages();
    requestAnimationFrame(() => {
      if (listEl) listEl.scrollTop = listEl.scrollHeight;
    });
  });

  const unwatch = watchChat(widgetId, state => {
    if (running()) return;
    setMessages(state.messages);
    setSessionId(state.sessionId ?? '');
    setSessionCwd(state.sessionCwd ?? '');
  });
  onCleanup(() => {
    unwatch();
    ++runToken;
    detach?.();
    const runId = activeRunId;
    if (runId) {
      void invoke('dsh_cancel', { runId }).catch(error => {
        logger.error('dsh', `could not cancel the task on unmount: ${error}`);
      });
    }
  });

  const actions = <>
    <button class="dsh-icon" type="button" title={t('deepseekHarness.newChat')} onClick={newChat}>
      <SquarePlus size={13} strokeWidth={1.5} />
    </button>
    <Show when={props._onConfigure}>
      <button class="dsh-icon" type="button" title={t('deepseekHarness.settings')} onClick={() => props._onConfigure?.()}>
        <Settings2 size={13} strokeWidth={1.5} />
      </button>
    </Show>
  </>;

  return (
    <div class="dsh-widget">
      <WidgetHeader mode={props.headerMode ?? 'normal'} icon={Bot} title={title()} actions={actions} />

      <Show
        when={workspace()}
        fallback={
          <div class="dsh-setup">
            <Bot size={26} strokeWidth={1.25} />
            <strong>{title()}</strong>
            <p>{t('deepseekHarness.setup')}</p>
            <button type="button" onClick={() => props._onConfigure?.()}>{t('deepseekHarness.setupAction')}</button>
          </div>
        }
      >
        <div class="dsh-body">
          <div class="dsh-messages" ref={listEl}>
            <Show
              when={messages().length || tools().length || running()}
              fallback={
                <div class="dsh-empty">
                  <strong>{t('deepseekHarness.emptyTitle')}</strong>
                  <span>{t('deepseekHarness.emptyHint')}</span>
                  <button type="button" onClick={() => setDraft(t('deepseekHarness.example'))}>{t('deepseekHarness.example')}</button>
                </div>
              }
            >
              <For each={messages()}>{message => (
                <div class={`dsh-message dsh-message--${message.role}`}>
                  <div class="dsh-bubble">
                    <Show when={message.reasoning}>
                      <details class="dsh-reasoning">
                        <summary>{t('deepseekHarness.reasoning')}</summary>
                        <div>{message.reasoning}</div>
                      </details>
                    </Show>
                    <div class="dsh-text">{message.content}</div>
                  </div>
                  <Show when={message.role === 'assistant' && message.content}>
                    <button class="dsh-copy" type="button" title={t('common.copy')} onClick={() => void copy(message)}>
                      <Show when={copiedId() === message.id} fallback={<Copy size={11} strokeWidth={1.5} />}>
                        <Check size={11} strokeWidth={1.5} />
                      </Show>
                    </button>
                  </Show>
                </div>
              )}</For>

              <Show when={tools().length}>
                <details class="dsh-tools" open={running()}>
                  <summary>{t('deepseekHarness.tools', { count: tools().length })}</summary>
                  <For each={tools()}>{step => (
                    <div class={`dsh-tool dsh-tool--${step.status}`}>
                      <span class="dsh-tool-dot" />
                      <strong>{step.tool}</strong>
                      <span>{step.summary}</span>
                    </div>
                  )}</For>
                </details>
              </Show>

              <Show when={running()}>
                <div class="dsh-running">
                  <span class="dsh-spinner" />
                  <span>{activity() || t('deepseekHarness.working')}</span>
                </div>
              </Show>
            </Show>
          </div>

          <form class="dsh-form" onSubmit={e => void submit(e)}>
            <textarea
              class="dsh-input"
              value={draft()}
              rows={1}
              placeholder={t('deepseekHarness.placeholder')}
              aria-label={t('deepseekHarness.placeholder')}
              spellcheck={false}
              disabled={running()}
              onInput={e => setDraft(e.currentTarget.value)}
              onKeyDown={onKeyDown}
            />
            <Show
              when={running()}
              fallback={
                <button class="dsh-send" type="submit" disabled={!draft().trim()} title={t('deepseekHarness.send')}>
                  <Send size={14} strokeWidth={1.5} />
                </button>
              }
            >
              <button class="dsh-send dsh-stop" type="button" disabled={stopping()} title={t('deepseekHarness.stop')} onClick={() => void stop()}>
                <Square size={13} strokeWidth={1.5} />
              </button>
            </Show>
          </form>
        </div>
      </Show>
    </div>
  );
}
