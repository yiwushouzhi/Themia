import { Show } from 'solid-js';
import { Info, ListChecks, Plug } from 'lucide-solid';
import ConfigTabs from '../../../src/components/ConfigTabs.tsx';
import { t } from '../../../src/i18n.ts';
import '../../../src/styles/config-base.css';
import './AiChatConfig.css';

interface AiChatConfigData {
  provider?: string;
  endpoint?: string;
  model?: string;
  apiKey?: string;
  task?: string;
  systemPrompt?: string;
}

interface AiChatConfigProps {
  config: AiChatConfigData;
  onChange: (c: AiChatConfigData) => void;
}

/** Placeholders are example URLs / model ids, not copy, so they stay literal. */
const ENDPOINT_EXAMPLE: Record<string, string> = {
  deepseek: 'https://api.deepseek.com',
  trae: 'https://your-gateway.example.com/v1',
};
const MODEL_EXAMPLE: Record<string, string> = {
  deepseek: 'deepseek-chat',
  trae: 'gpt-4o-mini',
};

export default function AiChatConfig(props: AiChatConfigProps) {
  function update<K extends keyof AiChatConfigData>(key: K, value: AiChatConfigData[K]) {
    props.onChange({ ...props.config, [key]: value });
  }

  const provider = () => props.config.provider ?? 'trae';
  const tabs = [
    { key: 'connection', label: t('aiChat.tab.connection'), icon: Plug },
    { key: 'task', label: t('aiChat.tab.task'), icon: ListChecks },
  ];

  return (
    <div class="ai-chat-config">
      <ConfigTabs tabs={tabs}>
        {(tab) => <>
          <Show when={tab === 'connection'}>
            <Show when={provider() === 'trae'}>
              <div class="cfg-callout">
                <Info class="cfg-callout-icon" size={16} strokeWidth={1.5} />
                <div class="cfg-callout-text">
                  <span class="cfg-callout-title">{t('aiChat.traeNoteTitle')}</span>
                  <span class="cfg-callout-desc">{t('aiChat.traeNoteDesc')}</span>
                </div>
              </div>
            </Show>

            <div class="design-row stacked">
              <div class="design-left">
                <span class="design-label">{t('aiChat.endpoint')}</span>
                <span class="design-desc">{t('aiChat.endpointDesc')}</span>
              </div>
              <div class="field">
                <input
                  class="text-input"
                  type="text"
                  spellcheck={false}
                  value={props.config.endpoint ?? ''}
                  placeholder={ENDPOINT_EXAMPLE[provider()]}
                  onInput={(e) => update('endpoint', e.currentTarget.value)}
                />
              </div>
            </div>

            <div class="design-row stacked">
              <div class="design-left">
                <span class="design-label">{t('aiChat.model')}</span>
                <span class="design-desc">{t('aiChat.modelDesc')}</span>
              </div>
              <div class="field">
                <input
                  class="text-input"
                  type="text"
                  spellcheck={false}
                  value={props.config.model ?? ''}
                  placeholder={MODEL_EXAMPLE[provider()]}
                  onInput={(e) => update('model', e.currentTarget.value)}
                />
              </div>
            </div>

            <div class="design-row stacked">
              <div class="design-left">
                <span class="design-label">{t('aiChat.apiKey')}</span>
                <span class="design-desc">{t('aiChat.apiKeyDesc')}</span>
              </div>
              <div class="field">
                <input
                  class="text-input"
                  type="password"
                  autocomplete="off"
                  spellcheck={false}
                  value={props.config.apiKey ?? ''}
                  placeholder="sk-..."
                  onInput={(e) => update('apiKey', e.currentTarget.value)}
                />
              </div>
            </div>
          </Show>

          <Show when={tab === 'task'}>
            <div class="design-row stacked">
              <div class="design-left">
                <span class="design-label">{t('aiChat.taskName')}</span>
                <span class="design-desc">{t('aiChat.taskNameDesc')}</span>
              </div>
              <div class="field">
                <input
                  class="text-input"
                  type="text"
                  value={props.config.task ?? ''}
                  placeholder={t('aiChat.taskPlaceholder')}
                  onInput={(e) => update('task', e.currentTarget.value)}
                />
              </div>
            </div>

            <div class="design-row stacked">
              <div class="design-left">
                <span class="design-label">{t('aiChat.systemPrompt')}</span>
                <span class="design-desc">{t('aiChat.systemPromptDesc')}</span>
              </div>
              <div class="field">
                <textarea
                  class="text-input ai-chat-config__prompt"
                  rows={5}
                  value={props.config.systemPrompt ?? ''}
                  placeholder={t('aiChat.systemPromptPlaceholder')}
                  onInput={(e) => update('systemPrompt', e.currentTarget.value)}
                />
              </div>
            </div>
          </Show>
        </>}
      </ConfigTabs>
    </div>
  );
}
