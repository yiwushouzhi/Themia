import { Bot, FolderOpen } from 'lucide-solid';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import ConfigTabs from '../../../src/components/ConfigTabs.tsx';
import NumberStepper from '../../../src/components/NumberStepper.tsx';
import '../../../src/styles/config-base.css';
import { t } from '../../../src/i18n.ts';
import './DeepSeekHarnessConfig.css';

interface DeepSeekHarnessConfigData {
  cliPath?: string;
  workingDir?: string;
  timeoutSecs?: number;
  [key: string]: unknown;
}

interface DeepSeekHarnessConfigProps {
  config: DeepSeekHarnessConfigData;
  onChange: (c: DeepSeekHarnessConfigData) => void;
}

export default function DeepSeekHarnessConfig(props: DeepSeekHarnessConfigProps) {
  async function pickCli() {
    try {
      const selected = await openDialog({
        multiple: false,
        directory: false,
        filters: [{ name: 'Applications', extensions: ['exe', 'cmd', 'bat'] }],
      });
      if (typeof selected === 'string') {
        props.onChange({ ...props.config, cliPath: selected });
      }
    } catch {
      // ignore: dialog cancelled or unavailable — keep the current value.
    }
  }

  async function pickWorkingDir() {
    try {
      const selected = await openDialog({ multiple: false, directory: true });
      if (typeof selected === 'string') {
        props.onChange({ ...props.config, workingDir: selected });
      }
    } catch {
      // ignore: dialog cancelled or unavailable — keep the current value.
    }
  }

  return (
    <ConfigTabs tabs={[{ key: 'general', label: t('common.general'), icon: Bot }]}>
      {() => <>
        <div class="design-row dsh-config__note-row">
          <span class="dsh-config__note">{t('deepseekHarness.config.requirement')}</span>
        </div>

        <div class="design-row">
          <div class="design-left">
            <span class="design-label">{t('deepseekHarness.config.cliPath.label')}</span>
            <span class="design-desc">{t('deepseekHarness.config.cliPath.desc')}</span>
          </div>
          <div class="dsh-config__path">
            <input
              class="dsh-config__input"
              type="text"
              value={props.config.cliPath ?? ''}
              placeholder="dsh"
              spellcheck={false}
              onInput={e => props.onChange({ ...props.config, cliPath: e.currentTarget.value })}
            />
            <button class="dsh-config__browse" type="button" title={t('deepseekHarness.config.browse')} onClick={pickCli}>
              <FolderOpen size={14} strokeWidth={1.5} />
            </button>
          </div>
        </div>

        <div class="design-row">
          <div class="design-left">
            <span class="design-label">{t('deepseekHarness.config.workingDir.label')}</span>
            <span class="design-desc">{t('deepseekHarness.config.workingDir.desc')}</span>
          </div>
          <div class="dsh-config__path">
            <input
              class="dsh-config__input"
              type="text"
              value={props.config.workingDir ?? ''}
              placeholder={t('deepseekHarness.config.workingDir.placeholder')}
              spellcheck={false}
              onInput={e => props.onChange({ ...props.config, workingDir: e.currentTarget.value })}
            />
            <button class="dsh-config__browse" type="button" title={t('deepseekHarness.config.browse')} onClick={pickWorkingDir}>
              <FolderOpen size={14} strokeWidth={1.5} />
            </button>
          </div>
        </div>

        <div class="design-row">
          <div class="design-left">
            <span class="design-label">{t('deepseekHarness.config.timeout.label')}</span>
            <span class="design-desc">{t('deepseekHarness.config.timeout.desc')}</span>
          </div>
          <NumberStepper
            value={props.config.timeoutSecs ?? 900}
            min={30}
            max={3600}
            step={30}
            unit="s"
            onChange={v => props.onChange({ ...props.config, timeoutSecs: v })}
          />
        </div>
      </>}
    </ConfigTabs>
  );
}
