# Web Search: SPEC

Experimental widget. A search box that opens a query in the default
browser. Mirror these `[S-NN]` tags in test names.

- **[S-01]** A single text input. Submitting (Enter) opens the selected engine's
  results URL via the `open_url` backend command, then clears the input.
- **[S-02]** Blank/whitespace-only queries are ignored (no navigation).
- **[S-03]** The query is URL-encoded (`engines.ts`). Supported providers are a
  closed set (`SearchEngine`): search engines google, bing, duckduckgo,
  startpage, baidu; AI assistants doubao, qwen, deepseek, kimi, metaso, chatgpt.
- **[S-04]** An unknown/missing configured engine falls back to google
  (`resolveEngine`); never throws.
- **[S-05]** Header is hidden by default; toggled via the widget context menu.
- **[S-06]** `launchMode` is `'web'` (default) or `'app'`. In web mode the selected
  provider's URL opens via `open_url`. AI providers whose site does not pre-fill
  from the URL (`prefills: false`) also copy the query to the clipboard via
  `clipboard_set` so it can be pasted into the chat box.
- **[S-07]** In app mode, submitting copies the query to the clipboard and
  launches `appPath` via `open_file`; if `appPath` is empty it falls back to the
  web path instead of swallowing the submit.
- **[S-08]** `autoPaste` (default true) applies in app mode: after copying the
  query and launching `appPath`, the backend waits for the app window to reach
  the foreground (up to 8 s) and sends Ctrl+V. Off (or on timeout) leaves the
  query on the clipboard only.
