import { Bot, FolderOpen } from 'lucide-solid';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import ConfigTabs from '../../../src/components/ConfigTabs.tsx';
import NumberStepper from '../../../src/components/NumberStepper.tsx';
import '../../../src/styles/config-base.css';
import { t } from '../../../src/i18n.ts';
import type { AgentProvider } from '../../../src/ipc.ts';
import './AgentChatConfig.css';

export interface AgentChatConfigData {
  cliPath?: string;
  workingDir?: string;
  model?: string;
  timeoutSecs?: number;
  [key: string]: unknown;
}

interface AgentChatConfigProps {
  provider: AgentProvider;
  config: AgentChatConfigData;
  onChange: (config: AgentChatConfigData) => void;
}

export default function AgentChatConfig(props: AgentChatConfigProps) {
  async function pickCli(): Promise<void> {
    try {
      const selected = await openDialog({
        multiple: false,
        directory: false,
        filters: [{ name: 'CLI', extensions: ['exe', 'cmd', 'bat'] }],
      });
      if (typeof selected === 'string') {
        props.onChange({ ...props.config, cliPath: selected });
      }
    } catch {
      // Dialog cancellation keeps the current setting.
    }
  }

  async function pickWorkingDir(): Promise<void> {
    try {
      const selected = await openDialog({ multiple: false, directory: true });
      if (typeof selected === 'string') {
        props.onChange({ ...props.config, workingDir: selected });
      }
    } catch {
      // Dialog cancellation keeps the current setting.
    }
  }

  const placeholder = () => props.provider === 'trae' ? 'traecli' : 'dsh';

  return (
    <ConfigTabs tabs={[{ key: 'general', label: t('common.general'), icon: Bot }]}>
      {() => <>
        <div class="agent-config-note">
          <strong>{props.provider === 'trae' ? 'TRAE CLI 2.0' : 'DeepSeek Harness (dsh)'}</strong>
          <span>{t(`agent.config.requirement.${props.provider}`)}</span>
        </div>

        <div class="design-row">
          <div class="design-left">
            <span class="design-label">{t('agent.config.cliPath.label')}</span>
            <span class="design-desc">{t('agent.config.cliPath.desc')}</span>
          </div>
          <div class="agent-config-path">
            <input
              class="agent-config-input"
              type="text"
              value={props.config.cliPath ?? ''}
              placeholder={placeholder()}
              spellcheck={false}
              onInput={event => props.onChange({ ...props.config, cliPath: event.currentTarget.value })}
            />
            <button class="agent-config-browse" type="button" title={t('agent.config.browse')} onClick={() => void pickCli()}>
              <FolderOpen size={14} strokeWidth={1.5} />
            </button>
          </div>
        </div>

        <div class="design-row">
          <div class="design-left">
            <span class="design-label">{t('agent.config.workingDir.label')}</span>
            <span class="design-desc">{t('agent.config.workingDir.desc')}</span>
          </div>
          <div class="agent-config-path">
            <input
              class="agent-config-input"
              type="text"
              value={props.config.workingDir ?? ''}
              placeholder={t('agent.config.workingDir.label')}
              spellcheck={false}
              onInput={event => props.onChange({ ...props.config, workingDir: event.currentTarget.value })}
            />
            <button class="agent-config-browse" type="button" title={t('agent.config.browse')} onClick={() => void pickWorkingDir()}>
              <FolderOpen size={14} strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {props.provider === 'trae' && (
          <div class="design-row">
            <div class="design-left">
              <span class="design-label">{t('agent.config.model.label')}</span>
              <span class="design-desc">{t('agent.config.model.desc')}</span>
            </div>
            <input
              class="agent-config-input agent-config-model"
              type="text"
              value={props.config.model ?? ''}
              placeholder={t('agent.config.model.placeholder')}
              spellcheck={false}
              onInput={event => props.onChange({ ...props.config, model: event.currentTarget.value })}
            />
          </div>
        )}

        <div class="design-row">
          <div class="design-left">
            <span class="design-label">{t('agent.config.timeout.label')}</span>
            <span class="design-desc">{t('agent.config.timeout.desc')}</span>
          </div>
          <NumberStepper
            value={props.config.timeoutSecs ?? 900}
            min={30}
            max={3600}
            step={30}
            unit="s"
            onChange={value => props.onChange({ ...props.config, timeoutSecs: value })}
          />
        </div>
      </>}
    </ConfigTabs>
  );
}
