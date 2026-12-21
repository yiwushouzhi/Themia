// Supported search engines and AI assistants. Adding a provider = extend this
// map and the SearchEngine union; the config dropdown + widget read from here.
export type SearchEngine =
  | 'google' | 'bing' | 'duckduckgo' | 'startpage' | 'baidu'
  | 'doubao' | 'qwen' | 'deepseek' | 'kimi' | 'metaso' | 'chatgpt';

export interface EngineDef {
  name: string;
  /** Search engines open results; AI providers open a chat. */
  kind: 'search' | 'ai';
  /** Build the full URL for a (non-empty, untrimmed) query. */
  url: (query: string) => string;
  /**
   * Whether the site honours the `q` URL parameter and pre-fills the prompt.
   * When false the widget still sends `q` (in case the site starts supporting
   * it), but also copies the query to the clipboard so it can be pasted in.
   */
  prefills: boolean;
}

export const ENGINES: Record<SearchEngine, EngineDef> = {
  google:     { name: 'Google',     kind: 'search', prefills: true, url: q => `https://www.google.com/search?q=${encodeURIComponent(q)}` },
  bing:       { name: 'Bing',       kind: 'search', prefills: true, url: q => `https://www.bing.com/search?q=${encodeURIComponent(q)}` },
  duckduckgo: { name: 'DuckDuckGo', kind: 'search', prefills: true, url: q => `https://duckduckgo.com/?q=${encodeURIComponent(q)}` },
  startpage:  { name: 'Startpage',  kind: 'search', prefills: true, url: q => `https://www.startpage.com/sp/search?query=${encodeURIComponent(q)}` },
  baidu:      { name: '百度',       kind: 'search', prefills: true, url: q => `https://www.baidu.com/s?wd=${encodeURIComponent(q)}` },

  doubao:     { name: '豆包',        kind: 'ai', prefills: false, url: q => `https://www.doubao.com/chat/?q=${encodeURIComponent(q)}` },
  qwen:       { name: '千问',        kind: 'ai', prefills: false, url: q => `https://www.qianwen.com/?q=${encodeURIComponent(q)}` },
  deepseek:   { name: 'DeepSeek',    kind: 'ai', prefills: false, url: q => `https://chat.deepseek.com/?q=${encodeURIComponent(q)}` },
  kimi:       { name: 'Kimi',        kind: 'ai', prefills: false, url: q => `https://www.kimi.com/?q=${encodeURIComponent(q)}` },
  metaso:     { name: '秘塔 AI 搜索', kind: 'ai', prefills: true,  url: q => `https://metaso.cn/?q=${encodeURIComponent(q)}` },
  chatgpt:    { name: 'ChatGPT',     kind: 'ai', prefills: true,  url: q => `https://chatgpt.com/?q=${encodeURIComponent(q)}` },
};

export const ENGINE_KEYS = Object.keys(ENGINES) as SearchEngine[];

export function resolveEngine(e: string | undefined): SearchEngine {
  return e && (e in ENGINES) ? (e as SearchEngine) : 'google';
}
