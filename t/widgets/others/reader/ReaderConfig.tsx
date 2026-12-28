import { FileText, FolderOpen, X } from 'lucide-solid';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import ConfigTabs from '../../../src/components/ConfigTabs.tsx';
import NumberStepper from '../../../src/components/NumberStepper.tsx';
import '../../../src/styles/config-base.css';
import { t } from '../../../src/i18n.ts';
import './ReaderConfig.css';

interface ReaderConfigData {
  path?: string;
  fontSize?: number;
  [key: string]: unknown;
}

interface ReaderConfigProps {
  config: ReaderConfigData;
  onChange: (c: ReaderConfigData) => void;
}

export default function ReaderConfig(props: ReaderConfigProps) {
  const path = () => props.config.path ?? '';
  const fontSize = () => props.config.fontSize ?? 14;

  async function pickFile() {
    try {
      const selected = await openDialog({
        multiple: false,
        directory: false,
        filters: [
          { name: t('reader.filterText'), extensions: ['txt', 'md', 'markdown', 'log', 'csv', 'json'] },
          { name: t('reader.filterImage'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'avif'] },
        ],
      });
      if (typeof selected === 'string') {
        props.onChange({ ...props.config, path: selected });
      }
    } catch {
      // ignore: the dialog was cancelled or is unavailable — keep the current file
    }
  }

  return (
    <ConfigTabs tabs={[{ key: 'general', label: t('common.general'), icon: FileText }]}>
      {() => <>
        <div class="design-row">
          <div class="design-left">
            <span class="design-label">{t('reader.fileLabel')}</span>
            <span class="design-desc">{t('reader.fileDesc')}</span>
          </div>
          <div class="reader-config__path">
            <input
              class="reader-config__input"
              type="text"
              value={path()}
              placeholder={t('reader.fileDesc')}
              spellcheck={false}
              title={path()}
              onInput={(e) => props.onChange({ ...props.config, path: e.currentTarget.value })}
            />
            <button
              class="reader-config__browse"
              type="button"
              title={t('reader.pickFile')}
              aria-label={t('reader.pickFile')}
              onClick={() => { void pickFile(); }}
            ><FolderOpen size={14} strokeWidth={1.5} /></button>
            <button
              class="reader-config__browse"
              type="button"
              title={t('reader.clearFile')}
              aria-label={t('reader.clearFile')}
              disabled={!path()}
              onClick={() => props.onChange({ ...props.config, path: '' })}
            ><X size={14} strokeWidth={1.5} /></button>
          </div>
        </div>

        <div class="design-row">
          <div class="design-left">
            <span class="design-label">{t('reader.fontSizeLabel')}</span>
            <span class="design-desc">{t('reader.fontSizeDesc')}</span>
          </div>
          <NumberStepper
            value={fontSize()}
            min={10}
            max={40}
            step={1}
            unit="px"
            onChange={(v) => props.onChange({ ...props.config, fontSize: v })}
          />
        </div>
      </>}
    </ConfigTabs>
  );
}
