import { lazy } from 'solid-js';
import DeepSeekHarness from './DeepSeekHarness.tsx';
import { Bot } from 'lucide-solid';
import type { WidgetDefinition } from '../../../src/widgets/registry.tsx';
import { t } from '../../../src/i18n.ts';

// [R1] Config panels render only inside the config window; keeping them lazy
// keeps them out of every overlay's chunk.
const DeepSeekHarnessConfig = lazy(() => import('./DeepSeekHarnessConfig.tsx'));

const deepseekHarness: WidgetDefinition = {
  component: DeepSeekHarness,
  configComponent: DeepSeekHarnessConfig,
  get label() { return t('widget.deepseekHarness.label'); },
  get description() { return t('widget.deepseekHarness.description'); },
  icon: () => <Bot size={20} strokeWidth={1.5} />,
  category: 'Others',
  // Conversation widget: needs room for a reply and a readable tool list.
  popOut: true,
  defaultSize: { width: 420, height: 420 },
  defaultConfig: {
    cliPath: 'dsh',
    workingDir: '',
    timeoutSecs: 900,
    label: '',
  },
};

export default deepseekHarness;
