import { lazy } from 'solid-js';
import Trae from './Trae.tsx';
import { Bot } from 'lucide-solid';
import type { WidgetDefinition } from '../../../src/widgets/registry.tsx';
import { t } from '../../../src/i18n.ts';

// [R1] Config panels render only inside the config window, but the registry
// is imported by every overlay renderer. Loading this lazily keeps it out of
// the overlay's chunk.
const TraeConfig = lazy(() => import('./TraeConfig.tsx'));

const trae: WidgetDefinition = {
  component: Trae,
  configComponent: TraeConfig,
  get label() { return t('widget.trae.label'); },
  get description() { return t('widget.trae.description'); },
  icon: () => <Bot size={20} strokeWidth={1.5} />,
  category: 'Others',
  // Natural-language Agent conversation with persistent sessions.
  popOut: true,
  defaultSize: { width: 420, height: 420 },
  defaultConfig: {
    cliPath: 'traecli',
    workingDir: '',
    model: '',
    timeoutSecs: 900,
    label: '',
  },
};

export default trae;
