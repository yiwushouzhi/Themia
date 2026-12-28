import { createSignal, createEffect, createMemo, onMount, onCleanup, For, Show } from 'solid-js';
import { Bookmark, BookmarkPlus, BookOpen, Copy, RotateCw, X } from 'lucide-solid';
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

/** A saved reading position. `ratio` is a fraction of the scroll range, not a
 *  pixel offset, so a bookmark still lands on the same paragraph after the font
 *  size or the widget gets resized. */
interface ReaderBookmark {
  path: string;
  ratio: number;
}

function isBookmark(value: unknown): value is ReaderBookmark {
  if (!value || typeof value !== 'object') return false;
  const { path, ratio } = value as ReaderBookmark;
  return typeof path === 'string' && typeof ratio === 'number' && Number.isFinite(ratio);
}

export default function Reader(props: ReaderProps) {
  const layoutStore = useLayout();
  const [state, setState] = createSignal<ReaderState>({ kind: 'empty' });
  const [zoom, setZoom] = createSignal(1);
  // Bumped by the reload button: the effect below re-runs for the SAME path.
  const [revision, setRevision] = createSignal(0);
  // Right-click menu position, relative to the widget. Null means closed.
  const [menu, setMenu] = createSignal<{ x: number; y: number } | null>(null);
  // Bookmark panel visibility.
  const [panel, setPanel] = createSignal(false);
  // Bumped on every bookmark write so the reader memo re-reads the config.
  const [bookmarkRevision, setBookmarkRevision] = createSignal(0);
  let generation = 0;
  let rootEl: HTMLDivElement | undefined;
  let bodyEl: HTMLDivElement | undefined;
  let menuEl: HTMLDivElement | undefined;
  let panelEl: HTMLDivElement | undefined;
  let bookmarkBtnEl: HTMLButtonElement | undefined;
  /** Last-clicked reader wins the arrow keys. DOM focus is not usable here: the
   *  widget window is created with WS_EX_NOACTIVATE, so it never becomes the
   *  active window and `document.activeElement` stays on <body>. */
  let keyboardActive = false;

  const fontSize = () => Math.min(40, Math.max(10, props.fontSize ?? 14));
  const path = () => (props.path ?? '').trim();

  /** Locales shipped before the context menu have no `reader.copy`, and `t()`
   *  then hands back the key itself; show a readable word instead. */
  const copyLabel = createMemo(() => {
    const label = t('reader.copy');
    return !label || label === 'reader.copy' ? '复制' : label;
  });

  /** Same deal for the bookmark strings: a missing key renders as itself. */
  const label = (key: string, fallback: string): string => {
    const value = t(key);
    return !value || value === key ? fallback : value;
  };

  /** Every bookmark of this widget, across all files it has opened. Stored in the
   *  widget config next to `path`, so it survives a restart and stays per widget. */
  const bookmarks = createMemo<ReaderBookmark[]>(() => {
    // Touched so the memo also wakes on our own writes: the config lives in the
    // layout store, and not every store read is tracked.
    bookmarkRevision();
    const wid = props._widgetId;
    if (!wid) return [];
    const config = layoutStore.layout.widgets.find((w) => w.id === wid)?.config ?? {};
    const raw = config.bookmarks;
    return Array.isArray(raw) ? raw.filter(isBookmark) : [];
  });

  /** What the panel lists: only the file on screen, ordered by position. */
  const fileBookmarks = createMemo(() => {
    const current = path();
    return bookmarks()
      .filter((b) => b.path === current)
      .slice()
      .sort((a, b) => a.ratio - b.ratio);
  });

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

  function persistBookmarks(next: ReaderBookmark[]): void {
    const wid = props._widgetId;
    if (!wid) return;
    const current = layoutStore.layout.widgets.find((w) => w.id === wid)?.config ?? {};
    layoutStore.updateWidgetConfig(wid, { ...current, bookmarks: next });
    setBookmarkRevision((r) => r + 1);
  }

  /** Saves the current position. A repeated press at (nearly) the same place is
   *  ignored, so holding the button cannot pile up identical entries. */
  function addBookmark(): void {
    const body = bodyEl;
    const current = path();
    if (!body || !current) return;
    const range = body.scrollHeight - body.clientHeight;
    const ratio = range > 0 ? Math.round((body.scrollTop / range) * 1000) / 1000 : 0;
    if (fileBookmarks().some((b) => Math.abs(b.ratio - ratio) < 0.01)) return;
    persistBookmarks([...bookmarks(), { path: current, ratio }]);
    setPanel(true);
  }

  function jumpToBookmark(ratio: number): void {
    const body = bodyEl;
    if (!body) return;
    const range = body.scrollHeight - body.clientHeight;
    body.scrollTop = Math.max(0, Math.min(range, ratio * range));
    // The panel floats over the text, so it gets out of the way once the jump
    // has been made.
    setPanel(false);
  }

  function removeBookmark(target: ReaderBookmark): void {
    persistBookmarks(bookmarks().filter((b) => !(b.path === target.path && b.ratio === target.ratio)));
  }

  /** The webview has no native context menu, so copying has to be rebuilt in
   *  DOM. It only takes over when there is a selection — otherwise the widget's
   *  own right-click menu (settings, remove…) must still open. */
  function onTextContextMenu(e: MouseEvent): void {
    const selected = window.getSelection()?.toString() ?? '';
    if (!selected.trim()) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = rootEl?.getBoundingClientRect();
    setMenu({ x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) });
  }

  async function copySelection(): Promise<void> {
    const selected = window.getSelection()?.toString() ?? '';
    setMenu(null);
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(selected);
    } catch {
      // ignore: no async clipboard in this webview — use the legacy path
      const scratch = document.createElement('textarea');
      scratch.value = selected;
      scratch.style.position = 'fixed';
      scratch.style.opacity = '0';
      document.body.appendChild(scratch);
      scratch.select();
      document.execCommand('copy');
      scratch.remove();
    }
  }

  onMount(() => {
    // Dismissal for the two overlays. The copy menu closes on any click or
    // scroll; the bookmark panel only on a click outside itself, because
    // scrolling the text or the list must not make it vanish mid-use.
    const closeMenu = () => setMenu(null);
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      const inside = (el: Element | null | undefined) => !!el && target instanceof Node && el.contains(target);
      if (!inside(menuEl)) closeMenu();
      if (!inside(panelEl) && !inside(bookmarkBtnEl)) setPanel(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      closeMenu();
      setPanel(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('scroll', closeMenu, true);
    document.addEventListener('keydown', onKey);
    onCleanup(() => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('scroll', closeMenu, true);
      document.removeEventListener('keydown', onKey);
    });
  });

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
    // Arrow-key paging. Registered on the document because the widget itself can
    // never hold focus; the last pointerdown decides which reader owns the keys.
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      keyboardActive = !!rootEl && target instanceof Node && rootEl.contains(target);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!keyboardActive) return;
      const direction = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (direction === 0) return;
      const body = bodyEl;
      if (!body) return;
      e.preventDefault();
      // Just under a full viewport per press, so the last line of the previous
      // page stays visible as an anchor instead of being scrolled past.
      body.scrollBy({ top: direction * Math.max(40, body.clientHeight * 0.9), behavior: 'smooth' });
    };
    // Capture phase: a widget that stops pointerdown propagation must not be
    // able to leave this reader believing it is still the active one.
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    onCleanup(() => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    });
  });

  return (
    <div class="reader-widget" ref={(el) => { rootEl = el; }}>
      <WidgetHeader
        mode={props.headerMode ?? 'normal'}
        icon={BookOpen}
        title={title()}
        actions={
          <>
            <Show when={state().kind === 'text'}>
              <button
                class="reader-action"
                ref={(el) => { bookmarkBtnEl = el; }}
                title={label('reader.bookmark', '书签')}
                aria-label={label('reader.bookmark', '书签')}
                onClick={() => setPanel((open) => !open)}
              ><Bookmark size={13} strokeWidth={1.5} /></button>
            </Show>
            <button
              class="reader-action"
              title={t('reader.reload')}
              aria-label={t('reader.reload')}
              onClick={() => setRevision((r) => r + 1)}
            ><RotateCw size={13} strokeWidth={1.5} /></button>
          </>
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
            onContextMenu={onTextContextMenu}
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
      <Show when={panel() && state().kind === 'text'}>
        <div class="reader-bookmarks" ref={(el) => { panelEl = el; }}>
          <button class="reader-bookmarks__add" type="button" onClick={addBookmark}>
            <BookmarkPlus size={12} strokeWidth={1.5} />
            <span>{label('reader.bookmarkAdd', '记下当前位置')}</span>
          </button>
          <Show
            when={fileBookmarks().length > 0}
            fallback={<div class="reader-bookmarks__empty">{label('reader.bookmarkEmpty', '还没有书签')}</div>}
          >
            <div class="reader-bookmarks__list">
              <For each={fileBookmarks()}>
                {(b) => (
                  <div class="reader-bookmarks__item">
                    <button
                      class="reader-bookmarks__jump"
                      type="button"
                      onClick={() => jumpToBookmark(b.ratio)}
                    >{Math.round(b.ratio * 100)}%</button>
                    <button
                      class="reader-bookmarks__remove"
                      type="button"
                      title={label('reader.bookmarkRemove', '删除')}
                      aria-label={label('reader.bookmarkRemove', '删除')}
                      onClick={() => removeBookmark(b)}
                    ><X size={11} strokeWidth={1.5} /></button>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
      </Show>
      <Show when={menu()}>
        {(pos) => (
          <div
            class="reader-menu"
            ref={(el) => { menuEl = el; }}
            style={{
              left: `${Math.max(2, Math.min(pos().x, (rootEl?.clientWidth ?? 240) - 96))}px`,
              top: `${Math.max(2, Math.min(pos().y, (rootEl?.clientHeight ?? 200) - 34))}px`,
            }}
          >
            <button class="reader-menu__item" type="button" onClick={() => void copySelection()}>
              <Copy size={12} strokeWidth={1.5} />
              <span>{copyLabel()}</span>
            </button>
          </div>
        )}
      </Show>
    </div>
  );
}
