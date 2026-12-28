import { Search, FolderOpen } from 'lucide-solid';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import ConfigTabs from '../../../src/components/ConfigTabs.tsx';
import Dropdown from '../../../src/components/Dropdown.tsx';
import ToggleSwitch from '../../../src/components/ToggleSwitch.tsx';
import '../../../src/styles/config-base.css';
import { ENGINES, ENGINE_KEYS, resolveEngine } from './engines.ts';
import { t } from '../../../src/i18n.ts';
import './WebSearchConfig.css';

interface WebSearchConfigData {
  engine?: string;
  launchMode?: 'web' | 'app';
  appPath?: string;
  autoPaste?: boolean;
  [k: string]: unknown;
}

interface WebSearchConfigProps {
  config: WebSearchConfigData;
  onChange: (c: WebSearchConfigData) => void;
}

export default function WebSearchConfig(props: WebSearchConfigProps) {
  const engine = () => resolveEngine(props.config.engine);
  const launchMode = () => props.config.launchMode === 'app' ? 'app' : 'web';

  async function pickApp() {
    try {
      const selected = await openDialog({
        multiple: false,
        directory: false,
        filters: [{ name: 'Applications', extensions: ['exe', 'bat', 'cmd', 'lnk'] }],
      });
      if (typeof selected === 'string') {
        props.onChange({ ...props.config, appPath: selected });
      }
    } catch {
      // Dialog cancelled or unavailable: keep the current path.
    }
  }

  return (
    <ConfigTabs tabs={[{ key: 'general', label: t('common.general'), icon: Search }]}>
      {() => <>
        <div class="design-row">
          <div class="design-left">
            <span class="design-label">{t('webSearch.engine.label')}</span>
            <span class="design-desc">{t('webSearch.engine.desc')}</span>
          </div>
          <Dropdown
            value={engine()}
            options={ENGINE_KEYS.map(k => ({ value: k, label: ENGINES[k].name }))}
            onChange={(v) => props.onChange({ ...props.config, engine: resolveEngine(v) })}
          />
        </div>

        <div class="design-row">
          <div class="design-left">
            <span class="design-label">{t('webSearch.mode.label')}</span>
            <span class="design-desc">{t('webSearch.mode.desc')}</span>
          </div>
          <Dropdown
            value={launchMode()}
            options={[
              { value: 'web', label: t('webSearch.mode.web') },
              { value: 'app', label: t('webSearch.mode.app') },
            ]}
            onChange={(v) => props.onChange({ ...props.config, launchMode: v === 'app' ? 'app' : 'web' })}
          />
        </div>

        {launchMode() === 'app' && (
          <div class="design-row">
            <div class="design-left">
              <span class="design-label">{t('webSearch.autoPaste.label')}</span>
              <span class="design-desc">{t('webSearch.autoPaste.desc')}</span>
            </div>
            <ToggleSwitch
              checked={props.config.autoPaste ?? true}
              onChange={(v) => props.onChange({ ...props.config, autoPaste: v })}
            />
          </div>
        )}

        {launchMode() === 'app' && (
          <div class="design-row">
            <div class="design-left">
              <span class="design-label">{t('webSearch.appPath.label')}</span>
              <span class="design-desc">{t('webSearch.appPath.desc')}</span>
            </div>
            <div class="websearch-config__path">
              <input
                class="websearch-config__input"
                type="text"
                value={props.config.appPath ?? ''}
                placeholder={t('webSearch.appPath.placeholder')}
                spellcheck={false}
                onInput={(e) => props.onChange({ ...props.config, appPath: e.currentTarget.value })}
              />
              <button
                class="websearch-config__browse"
                type="button"
                title={t('webSearch.browse')}
                onClick={pickApp}
              >
                <FolderOpen size={14} strokeWidth={1.5} />
              </button>
            </div>
          </div>
        )}
      </>}
    </ConfigTabs>
  );
}
