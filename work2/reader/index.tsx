import { lazy } from 'solid-js';
import Reader from './Reader.tsx';
import { BookOpen } from 'lucide-solid';
import type { WidgetDefinition } from '../../../src/widgets/registry.tsx';
import { t } from '../../../src/i18n.ts';

// [R1] Config panels render only inside the config window, but the registry
// is imported by every overlay renderer. Loading this lazily keeps it out of
// the overlay's chunk.
const ReaderConfig = lazy(() => import('./ReaderConfig.tsx'));

const reader: WidgetDefinition = {
  component: Reader,
  configComponent: ReaderConfig,
  get label() { return t('widget.reader.label'); },
  get description() { return t('widget.reader.description'); },
  icon: () => <BookOpen size={20} strokeWidth={1.5} />,
  category: 'Others',
  defaultSize: { width: 340, height: 420 },
  // Reading wants a focused, resizable surface, so it opts into the pop-out
  // window the notes editor uses.
  popOut: true,
  defaultConfig: {
    path: '',
    // Per-instance, not a global design value: one reader can show a long
    // article while another shows a short cheatsheet in a larger type size.
    fontSize: 14,
  },
};

export default reader;
