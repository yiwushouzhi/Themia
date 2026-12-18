import { createEffect, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import {
  AlertCircle, ArrowUp, Brain, Check, Copy, MessageSquare, RotateCcw, Settings2, Sparkles, Square,
} from 'lucide-solid';
import WidgetHeader from '../../../src/components/WidgetHeader.tsx';
import type { HeaderMode } from '../../../src/widgets/registry.tsx';
import { invoke } from '../../../src/demo/invoke.ts';
import { logger } from '../../../src/debugLog.ts';
import { t } from '../../../src/i18n.ts';
import {
  buildChatRequest, chatHeaders, normalizeEndpoint, parseChatResponse,
  type ChatMessage, type ChatSettings,
} from './protocol.ts';
import { loadChat, saveChat, watchChat } from './chatStore.ts';
import './AiChat.css';

export interface AiChatProps {
  /** Which shipped widget this is: 'trae' | 'deepseek'. Branding only — the
   *  request path is identical because both speak chat completions. */
  provider?: string;
  endpoint?: string;
  model?: string;
  apiKey?: string;
  /** Short task name shown in the header ("Code review", "翻译助手"). */
  task?: string;
  systemPrompt?: string;
  headerMode?: HeaderMode;
  label?: string;
  _widgetId?: string;
  _onConfigure?: () => void;
}

/** The task prompts offered before the first message. They are conversation
 *  starters, not settings, so they stay a fixed translated set. */
const SUGGESTIONS = ['aiChat.suggest.summarize', 'aiChat.suggest.code', 'aiChat.suggest.plan'] as const;

export default function AiChat(props: AiChatProps) {
  const [messages, setMessages] = createSignal<ChatMessage[]>(loadChat(props._widgetId));
  const [input, setInput] = createSignal('');
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal('');
  const [copiedAt, setCopiedAt] = createSignal<number | null>(null);

  let listEl: HTMLDivElement | undefined;
  let inputEl: HTMLTextAreaElement | undefined;
  // Bumped for every turn and for Stop. A response whose token no longer
  // matches is stale and must not be appended (the backend cannot cancel an
  // in-flight request, so ignoring it is the only honest cancel).
  let turn = 0;

  const providerName = () =>
    props.provider === 'deepseek' ? t('aiChat.provider.deepseek') : t('aiChat.provider.trae');
  const providerIcon = () => (props.provider === 'deepseek' ? Brain : Sparkles);

  const settings = (): ChatSettings => ({
    endpoint: props.endpoint ?? '',
    model: props.model ?? '',
    apiKey: props.apiKey ?? '',
    systemPrompt: props.systemPrompt ?? '',
  });
  const configured = () => settings().endpoint.trim() !== '' && settings().apiKey.trim() !== '';

  const title = () => props.label || props.task?.trim() || providerName();

  function commit(next: ChatMessage[]): void {
    setMessages(next);
    saveChat(props._widgetId, next);
  }

  function append(message: ChatMessage): void {
    commit([...messages(), message]);
  }

  function scrollToBottom(): void {
    if (!listEl) return;
    queueMicrotask(() => {
      if (listEl) listEl.scrollTop = listEl.scrollHeight;
    });
  }

  // Follow the conversation as it grows, including while "thinking".
  createEffect(() => {
    messages();
    pending();
    scrollToBottom();
  });

  onMount(() => {
    const off = watchChat(props._widgetId, (next) => {
      // A pending turn owns the tail of the list; adopting another window's
      // snapshot mid-request would drop the reply when it lands.
      if (!pending()) setMessages(next);
    });
    onCleanup(off);
  });

  async function send(raw?: string): Promise<void> {
    const text = (raw ?? input()).trim();
    if (!text || pending()) return;

    const cfg = settings();
    if (!configured()) {
      setError(t('aiChat.notConfigured'));
      return;
    }

    const userMessage: ChatMessage = { role: 'user', content: text, at: Date.now() };
    const history = [...messages(), userMessage];
    commit(history);
    setInput('');
    setError('');
    const my = ++turn;
    setPending(true);

    try {
      const body = JSON.stringify(buildChatRequest(cfg, history));
      const response = await invoke('http_post', {
        url: normalizeEndpoint(cfg.endpoint),
        body,
        headers: chatHeaders(cfg.apiKey),
      });
      if (my !== turn) return; // stopped or superseded
      const reply = parseChatResponse(response);
      const assistant: ChatMessage = {
        role: 'assistant',
        content: reply.content,
        at: Date.now(),
      };
      if (reply.reasoning) assistant.reasoning = reply.reasoning;
      append(assistant);
    } catch (e) {
      if (my !== turn) return;
      const text = e instanceof Error ? e.message : String(e);
      logger.warn('ai-chat', `request failed: ${text}`);
      append({ role: 'assistant', content: text, at: Date.now(), error: true });
      setError(text);
    } finally {
      if (my === turn) setPending(false);
    }
  }

  function stop(): void {
    turn++;
    setPending(false);
  }

  function onKeyDown(e: KeyboardEvent): void {
    // `isComposing` keeps Enter that commits an IME candidate (Chinese, Japanese,
    // Korean) from also sending the message.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  function startNewChat(): void {
    if (messages().length && !window.confirm(t('aiChat.clearConfirm'))) return;
    turn++;
    setPending(false);
    setError('');
    commit([]);
    inputEl?.focus();
  }

  function useSuggestion(text: string): void {
    setInput(text);
    inputEl?.focus();
  }

  function copyMessage(message: ChatMessage): void {
    void navigator.clipboard.writeText(message.content).then(
      () => setCopiedAt(message.at),
      (e) => logger.warn('ai-chat', `clipboard write failed: ${String(e)}`),
    );
  }

  // A function rather than one JSX value: the pop-out window renders the widget
  // with `headerMode="none"`, so the same buttons have to be instantiable in the
  // standalone toolbar row below (one node cannot live in two places).
  const actions = () => (
    <>
      <Show when={messages().length > 0}>
        <button
          class="ai-chat__header-btn"
          title={t('aiChat.newChat')}
          aria-label={t('aiChat.newChat')}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); startNewChat(); }}
        ><RotateCcw size={13} strokeWidth={1.5} /></button>
      </Show>
      <Show when={props._onConfigure}>
        <button
          class="ai-chat__header-btn"
          title={t('aiChat.openSettings')}
          aria-label={t('aiChat.openSettings')}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); props._onConfigure?.(); }}
        ><Settings2 size={13} strokeWidth={1.5} /></button>
      </Show>
    </>
  );

  return (
    <div class="ai-chat-widget">
      <WidgetHeader
        mode={props.headerMode ?? 'normal'}
        icon={providerIcon()}
        title={title()}
        actions={actions()}
      />
      {/* A header-less host (the pop-out window) has no band for the actions,
          and a chat with no way to start over would be a dead end. */}
      <Show when={props.headerMode === 'none'}>
        <div class="ai-chat__toolbar">{actions()}</div>
      </Show>
      <div class="widget-body ai-chat__body">
        <Show
          when={configured()}
          fallback={(
            <div class="ai-chat__setup">
              <span class="ai-chat__setup-icon"><MessageSquare size={22} strokeWidth={1.5} /></span>
              <span class="ai-chat__setup-title">{t('aiChat.setupTitle')}</span>
              <span class="ai-chat__setup-desc">{t('aiChat.setupDesc')}</span>
              <Show when={props._onConfigure}>
                <button class="ai-chat__setup-btn" onClick={() => props._onConfigure?.()}>
                  {t('aiChat.openSettings')}
                </button>
              </Show>
            </div>
          )}
        >
          <div class="ai-chat__list" ref={listEl}>
            <Show when={messages().length === 0}>
              <div class="ai-chat__intro">
                <span class="ai-chat__intro-title">{props.task?.trim() || providerName()}</span>
                <span class="ai-chat__intro-desc">{t('aiChat.introDesc')}</span>
                <div class="ai-chat__chips">
                  <For each={SUGGESTIONS}>
                    {(key) => (
                      <button class="ai-chat__chip" onClick={() => useSuggestion(t(key))}>
                        {t(key)}
                      </button>
                    )}
                  </For>
                </div>
              </div>
            </Show>

            <For each={messages()}>
              {(message) => (
                <div
                  class="ai-chat__row"
                  classList={{
                    'ai-chat__row--user': message.role === 'user',
                    'ai-chat__row--error': message.error === true,
                  }}
                >
                  <div class="ai-chat__bubble">
                    <Show when={message.reasoning}>
                      {(reasoning) => (
                        <details class="ai-chat__reasoning">
                          <summary>{t('aiChat.reasoning')}</summary>
                          <div class="ai-chat__reasoning-body">{reasoning()}</div>
                        </details>
                      )}
                    </Show>
                    <Show when={message.content}>
                      <div class="ai-chat__content">{message.content}</div>
                    </Show>
                    <Show when={message.role === 'assistant' && !message.error}>
                      <button
                        class="ai-chat__copy"
                        title={t('common.copy')}
                        aria-label={t('common.copy')}
                        onClick={() => copyMessage(message)}
                      >
                        <Show when={copiedAt() === message.at} fallback={<Copy size={11} strokeWidth={1.5} />}>
                          <Check size={11} strokeWidth={2} />
                        </Show>
                      </button>
                    </Show>
                  </div>
                </div>
              )}
            </For>

            <Show when={pending()}>
              <div class="ai-chat__row">
                <div class="ai-chat__bubble ai-chat__bubble--typing">
                  <span class="ai-chat__dot" />
                  <span class="ai-chat__dot" />
                  <span class="ai-chat__dot" />
                </div>
              </div>
            </Show>
          </div>

          <Show when={error()}>
            <div class="ai-chat__error">
              <AlertCircle size={12} strokeWidth={1.5} />
              <span class="ai-chat__error-text">{error()}</span>
            </div>
          </Show>

          <div class="ai-chat__composer">
            <textarea
              ref={inputEl}
              class="ai-chat__input"
              rows={1}
              value={input()}
              placeholder={t('aiChat.placeholder')}
              spellcheck={false}
              onInput={(e) => setInput(e.currentTarget.value)}
              onKeyDown={onKeyDown}
            />
            <button
              class="ai-chat__send"
              classList={{ 'ai-chat__send--stop': pending() }}
              title={pending() ? t('aiChat.stop') : t('aiChat.send')}
              aria-label={pending() ? t('aiChat.stop') : t('aiChat.send')}
              disabled={!pending() && input().trim() === ''}
              onClick={() => { if (pending()) stop(); else void send(); }}
            >
              <Show when={pending()} fallback={<ArrowUp size={15} strokeWidth={2} />}>
                <Square size={12} strokeWidth={2} />
              </Show>
            </button>
          </div>
        </Show>
      </div>
    </div>
  );
}
