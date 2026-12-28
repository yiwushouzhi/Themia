import { createSignal } from 'solid-js';
import { Search } from 'lucide-solid';
import { invoke } from '../../../src/demo/invoke.ts';
import { logger } from '../../../src/debugLog.ts';
import { t } from '../../../src/i18n.ts';
import { ENGINES, resolveEngine } from './engines.ts';
import WidgetHeader from '../../../src/components/WidgetHeader.tsx';
import type { HeaderMode } from '../../../src/widgets/registry.tsx';
import './WebSearch.css';

export interface WebSearchProps {
  engine?: string;
  launchMode?: 'web' | 'app';
  appPath?: string;
  autoPaste?: boolean;
  headerMode?: HeaderMode;
  label?: string;
}

export default function WebSearch(props: WebSearchProps) {
  const [query, setQuery] = createSignal('');
  const engine = () => resolveEngine(props.engine);
  const appMode = () => props.launchMode === 'app';

  async function submit(e: Event) {
    e.preventDefault();
    const q = query().trim();
    if (!q) return;
    const def = ENGINES[engine()];

    if (appMode()) {
      const path = (props.appPath ?? '').trim();
      if (path) {
        // A desktop app has no URL to carry the prompt, so the query goes to
        // the clipboard first; then the app is launched (and, when auto-paste
        // is on, the backend sends Ctrl+V once its window is in front).
        await invoke('clipboard_set', { text: q })
          .catch(err => logger.error('web-search', `clipboard_set failed: ${err}`));
        const launch = (props.autoPaste ?? true)
          ? invoke('launch_app_and_paste', { path })
          : invoke('open_file', { path });
        launch.catch(err => logger.error('web-search', `launch failed: ${err}`));
        setQuery('');
        return;
      }
      // No path configured: fall through to the browser rather than swallowing
      // the submit silently.
    }

    // Providers that don't pre-fill from the URL still get the query on the
    // clipboard so it can be pasted straight into the chat box.
    if (!def.prefills) {
      invoke('clipboard_set', { text: q })
        .catch(err => logger.error('web-search', `clipboard_set failed: ${err}`));
    }
    invoke('open_url', { url: def.url(q) })
      .catch(err => logger.error('web-search', `open_url failed: ${err}`));
    setQuery('');
  }

  return (
    <div class="websearch-widget">
      <WidgetHeader
        mode={props.headerMode ?? 'normal'}
        icon={Search}
        title={props.label || t('widget.webSearch.label')}
      />
      <div class="widget-body">
      <form class="websearch-form" onSubmit={submit}>
        <span class="websearch-icon"><Search size={13} strokeWidth={1.5} /></span>
        <input
          class="websearch-input"
          type="text"
          placeholder={`Search ${ENGINES[engine()].name}…`}
          value={query()}
          onInput={e => setQuery(e.currentTarget.value)}
          spellcheck={false}
          autocomplete="off"
        />
      </form>
      </div>
    </div>
  );
}
