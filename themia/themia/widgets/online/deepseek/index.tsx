import { lazy } from 'solid-js';
import AiChat from '../ai-chat/AiChat.tsx';
import { Brain } from 'lucide-solid';
import type { WidgetDefinition } from '../../../src/widgets/registry.tsx';
import { t } from '../../../src/i18n.ts';

// [R1] Config panels render only inside the config window, but the registry
// is imported by every overlay renderer. Loading this lazily keeps it out of
// the overlay's chunk.
const AiChatConfig = lazy(() => import('../ai-chat/AiChatConfig.tsx'));

const deepseek: WidgetDefinition = {
  component: AiChat,
  configComponent: AiChatConfig,
  get label() { return t('aiChat.deepseekLabel'); },
  get description() { return t('aiChat.deepseekDesc'); },
  icon: () => <Brain size={20} strokeWidth={1.5} />,
  category: 'Online',
  defaultSize: { width: 320, height: 380 },
  popOut: true,
  defaultConfig: {
    provider: 'deepseek',
    endpoint: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    apiKey: '',
    task: '',
    systemPrompt: '',
    headerMode: 'normal',
  },
};

export default deepseek;
