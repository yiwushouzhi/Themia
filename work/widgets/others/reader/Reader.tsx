import { createSignal, createEffect, createMemo, onMount, onCleanup, Show } from 'solid-js';
import { BookOpen, ChevronDown, ChevronUp, RotateCw } from 'lucide-solid';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { stat } from '@tauri-apps/plugin-fs';
import WidgetHeader from '../../../src/components/WidgetHeader.tsx';
import type { HeaderMode } from '../../../src/widgets/registry.tsx';
import { useLayout } from '../../../src/viewContext.tsx';
import { t } from '../../../src/i18n.ts';
import { fileName, isImageFile, formatSize, decodeText } from './readerFile.ts';
import './Reader.css';

/** Text larger than this is refused instead of being pulled into the renderer:
 *  a 200 MB log would freeze the webview long before it finished laying out. */
const TEXT_MAX_BYTES = 2 * 1024 * 1024;
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 8;

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export interface ReaderProps {
  path?: string;
  fontSize?: number;
  headerMode?: HeaderMode;
  label?: string;
  _widgetId?: string;
}

/** What the body is showing right now. `empty` and `error` are distinct so a
 *  broken path never looks like "you have not picked a file yet". */
type ReaderState =
  | { kind: 'empty' }
  | { kind: 'loading' }
  | { kind: 'text'; text: string }
  | { kind: 'image'; src: string }
  | { kind: 'error'; message: string };

export default function Reader(props: ReaderProps) {
  const layoutStore = useLayout();
  const [state, setState] = createSignal<ReaderState>({ kind: 'empty' });
  const [zoom, setZoom] = createSignal(1);
  // Whether there is anything above/below, so the pager can hide at the edges.
  const [canPage, setCanPage] = createSignal({ up: false, down: false });
  // Bumped by the reload button: the effect below re-runs for the SAME path.
  const [revision, setRevision] = createSignal(0);
  let generation = 0;
  let rootEl: HTMLDivElement | undefined;
  let bodyEl: HTMLDivElement | undefined;
  /** Last-clicked reader wins the arrow keys. DOM focus is not usable here: the
   *  widget window is created with WS_EX_NOACTIVATE, so it never becomes the
   *  active window and `document.activeElement` stays on <body>. */
  let keyboardActive = false;

  const fontSize = () => Math.min(40, Math.max(10, props.fontSize ?? 14));
  const path = () => (props.path ?? '').trim();

  const title = createMemo(() => props.label || (path() ? fileName(path()) : t('widget.reader.label')));
  const text = createMemo(() => {
    const s = state();
    return s.kind === 'text' ? s.text : '';
  });
  const imageSrc = createMemo(() => {
    const s = state();
    return s.kind === 'image' ? s.src : '';
  });
  const errorMessage = createMemo(() => {
    const s = state();
    return s.kind === 'error' ? s.message : '';
  });

  /** Size is advisory: a missing `stat` permission (or a special file with no
   *  size) must not stop the read, so it degrades to "no pre-check". */
  async function fileSize(target: string): Promise<number | null> {
    try {
      const info = await stat(target);
      return typeof info.size === 'number' ? info.size : null;
    } catch {
      // ignore: the size cap is a guard rail, not a requirement to read the file
      return null;
    }
  }

  async function load(target: string): Promise<void> {
    const token = ++generation;
    setZoom(1);
    if (!target) {
      setState({ kind: 'empty' });
      return;
    }
    setState({ kind: 'loading' });
    try {
      if (isImageFile(target)) {
        // Same command the gallery uses: it caps the file size and returns a
        // data URL, so nothing but the pixels crosses the IPC boundary.
        const src = await invoke<string>('read_image_base64', { path: target });
        if (token !== generation) return;
        setState({ kind: 'image', src });
        return;
      }
      const size = await fileSize(target);
      if (token !== generation) return;
      if (size !== null && size > TEXT_MAX_BYTES) {
        setState({ kind: 'error', message: t('reader.tooLarge', { size: formatSize(size) }) });
        return;
      }
      // Raw bytes, not `readTextFile`: that decodes as UTF-8 unconditionally, so
      // a GBK/ANSI file came out as mojibake. Here the command is only a byte
      // pipe and the encoding is decided by decodeText.
      const dataUrl = await invoke<string>('read_image_base64', { path: target });
      if (token !== generation) return;
      const comma = dataUrl.indexOf(',');
      const bytes = base64ToBytes(comma === -1 ? dataUrl : dataUrl.slice(comma + 1));
      setState({ kind: 'text', text: decodeText(bytes) });
    } catch (e) {
      if (token !== generation) return;
      setState({ kind: 'error', message: String(e) });
    }
  }

  createEffect(() => {
    const target = path();
    revision();
    void load(target);
  });

  /** Writing back through the layout store, because a display component only
   *  receives config: the drop handler has to persist the path itself. */
  function persistPath(next: string): void {
    const wid = props._widgetId;
    if (!wid) return;
    const current = layoutStore.layout.widgets.find((w) => w.id === wid)?.config ?? {};
    layoutStore.updateWidgetConfig(wid, { ...current, path: next });
  }

  function resetZoom(): void {
    setZoom(1);
  }

  /** Re-measures the pager state. Cheap enough to call on every scroll frame. */
  function refreshPager(): void {
    const body = bodyEl;
    if (!body) {
      setCanPage({ up: false, down: false });
      return;
    }
    const max = body.scrollHeight - body.clientHeight;
    setCanPage({ up: body.scrollTop > 1, down: body.scrollTop < max - 1 });
  }

  /** One "page" is just under a full viewport, so the last visible line stays as
   *  an anchor instead of being scrolled past. */
  function page(direction: -1 | 1): void {
    const body = bodyEl;
    if (!body) return;
    body.scrollBy({
      top: direction * Math.max(40, body.clientHeight * 0.9),
      behavior: 'smooth',
    });
  }

  onMount(() => {
    // Registered natively rather than through JSX: a delegated wheel listener
    // is passive in Chromium, so `preventDefault` would be ignored and
    // Ctrl+wheel would zoom the whole widget layer instead of the image.
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || state().kind !== 'image') return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setZoom((z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * factor * 100) / 100)));
    };
    rootEl?.addEventListener('wheel', onWheel, { passive: false });
    onCleanup(() => rootEl?.removeEventListener('wheel', onWheel));
  });

  onMount(() => {
    // Tauri swallows OS file drops before the DOM sees them, so a drop has to be
    // attributed by hit-testing the reported pointer position against this
    // widget: several widgets share one window.
    let dispose: (() => void) | undefined;
    let stopped = false;
    void (async () => {
      try {
        const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
          const payload = event.payload;
          if (payload.type !== 'drop') return;
          const dropped = payload.paths[0];
          if (!dropped) return;
          const ratio = window.devicePixelRatio || 1;
          const hit = document.elementFromPoint(payload.position.x / ratio, payload.position.y / ratio);
          if (!rootEl || !hit || !rootEl.contains(hit)) return;
          persistPath(dropped);
        });
        if (stopped) {
          unlisten();
          return;
        }
        dispose = unlisten;
      } catch {
        // ignore: dropping is an enhancement, the settings picker still works
      }
    })();
    onCleanup(() => {
      stopped = true;
      dispose?.();
    });
  });

  onMount(() => {
    // Arrow-key paging. Registered on the document because a WS_EX_NOACTIVATE
    // widget window cannot hold keyboard focus; the last pointerdown decides
    // which reader owns the keys. (Only reachable where JS keydown is delivered
    // at all, e.g. the pop-out window — see the pager buttons for the reason.)
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      keyboardActive = !!rootEl && target instanceof Node && rootEl.contains(target);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!keyboardActive) return;
      const direction = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (direction === 0) return;
      if (!bodyEl) return;
      e.preventDefault();
      page(direction);
    };
    // Capture phase: a widget that stops pointerdown propagation must not be
    // able to leave this reader believing it is still the active one.
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);

    const body = bodyEl;
    body?.addEventListener('scroll', refreshPager, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => refreshPager()) : null;
    if (body) observer?.observe(body);
    refreshPager();

    onCleanup(() => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      body?.removeEventListener('scroll', refreshPager);
      observer?.disconnect();
    });
  });

  // Content changed (file loaded, font size, zoom), so the page bounds moved.
  createEffect(() => {
    state();
    zoom();
    requestAnimationFrame(refreshPager);
  });

  return (
    <div class="reader-widget" ref={(el) => { rootEl = el; }}>
      <WidgetHeader
        mode={props.headerMode ?? 'normal'}
        icon={BookOpen}
        title={title()}
        actions={
          <button
            class="reader-action"
            title={t('reader.reload')}
            aria-label={t('reader.reload')}
            onClick={() => setRevision((r) => r + 1)}
          ><RotateCw size={13} strokeWidth={1.5} /></button>
        }
      />
      <div class="widget-body reader-body" ref={(el) => { bodyEl = el; }}>
        <Show when={state().kind === 'empty'}>
          <div class="reader-empty">
            <BookOpen size={22} strokeWidth={1.2} />
            <span class="reader-empty__title">{t('reader.emptyTitle')}</span>
            <span class="reader-empty__hint">{t('reader.emptyHint')}</span>
          </div>
        </Show>

        <Show when={state().kind === 'loading'}>
          <div class="reader-hint">{t('reader.loading')}</div>
        </Show>

        <Show when={errorMessage()}>
          <div class="reader-error">
            <span class="reader-error__title">{t('reader.errorTitle')}</span>
            <span class="reader-error__message">{errorMessage()}</span>
            <span class="reader-error__hint">{t('reader.errorHint')}</span>
            <Show when={path()}><span class="reader-error__path">{path()}</span></Show>
          </div>
        </Show>

        <Show when={state().kind === 'text'}>
          <pre
            class="reader-text"
            style={{ '--reader-font-size': `${fontSize()}px` }}
          >{text()}</pre>
        </Show>

        <Show when={state().kind === 'image'}>
          <div class="reader-image-wrap" onDblClick={resetZoom}>
            <img
              class="reader-image"
              src={imageSrc()}
              alt={fileName(path())}
              style={{ width: `${zoom() * 100}%` }}
              draggable={false}
            />
          </div>
          <Show when={zoom() !== 1}>
            <span class="reader-zoom">{Math.round(zoom() * 100)}%</span>
          </Show>
        </Show>
      </div>
      <Show when={canPage().up || canPage().down}>
        <div class="reader-pager">
          <button
            class="reader-pager__btn"
            type="button"
            title={t('reader.pageUp')}
            aria-label={t('reader.pageUp')}
            disabled={!canPage().up}
            onClick={() => page(-1)}
          ><ChevronUp size={14} strokeWidth={1.5} /></button>
          <button
            class="reader-pager__btn"
            type="button"
            title={t('reader.pageDown')}
            aria-label={t('reader.pageDown')}
            disabled={!canPage().down}
            onClick={() => page(1)}
          ><ChevronDown size={14} strokeWidth={1.5} /></button>
        </div>
      </Show>
    </div>
  );
}
