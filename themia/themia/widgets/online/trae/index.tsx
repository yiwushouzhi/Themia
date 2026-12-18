import { lazy } from 'solid-js';
import AiChat from '../ai-chat/AiChat.tsx';
import { Sparkles } from 'lucide-solid';
import type { WidgetDefinition } from '../../../src/widgets/registry.tsx';
import { t } from '../../../src/i18n.ts';

// [R1] Config panels render only inside the config window, but the registry
// is imported by every overlay renderer. Loading this lazily keeps it out of
// the overlay's chunk.
const AiChatConfig = lazy(() => import('../ai-chat/AiChatConfig.tsx'));

const trae: WidgetDefinition = {
  component: AiChat,
  configComponent: AiChatConfig,
  get label() { return t('aiChat.traeLabel'); },
  get description() { return t('aiChat.traeDesc'); },
  icon: () => <Sparkles size={20} strokeWidth={1.5} />,
  category: 'Online',
  defaultSize: { width: 320, height: 380 },
  popOut: true,
  defaultConfig: {
    provider: 'trae',
    // Trae publishes no chat API of its own, so the endpoint is deliberately
    // empty: the user points the widget at their OpenAI-compatible gateway
    // (a local proxy, a relay, or a self-hosted model server). Shipping a
    // guessed URL would be a broken default rather than a working one.
    endpoint: '',
    model: '',
    apiKey: '',
    task: '',
    systemPrompt: '',
    headerMode: 'normal',
  },
};

export default trae;
