# AI Chat (Trae / DeepSeek): Spec

Two registered widgets (`trae`, `deepseek`) share this one implementation. They
differ only in branding and defaults: both are a task conversation on the
desktop, and both speak the same OpenAI-style chat-completions contract.

Behavior tags are stable IDs. Append a new [S-NN] when adding behavior; never
renumber or reuse.

## Display
- [S-01] Header shows the widget's `label`, else its `task` name, else the
  provider name; icon is Sparkles (Trae) or Brain (DeepSeek). Header modes come
  from `WidgetHeader`; a "New chat" action appears once a conversation exists,
  and a settings action appears when the grid supplies `_onConfigure`.
- [S-02] With no endpoint or no API key configured, the body shows a setup state
  (icon, title, description, "Open settings") instead of the conversation. The
  button opens this widget's config panel; it is hidden in a host that provides
  no `_onConfigure` (Add-Widget preview).
- [S-03] An empty conversation shows the task name (or provider name), a
  one-line hint, and three translated starter prompts. Clicking a prompt fills
  the composer and focuses it; it does not send.
- [S-04] Messages are bubbles: user right-aligned in the accent tint, assistant
  left-aligned on the card surface, failures in the destructive tint. Assistant
  bubbles carry a hover-revealed copy button; message text is selectable and
  rendered as pre-wrapped plain text (no markdown parser).
- [S-05] A pending request shows an animated three-dot bubble. Stop bumps the
  turn token and clears the indicator; the in-flight request is not cancellable
  backend-side, and its late answer is discarded.
- [S-06] The newest failure is also shown as a dismissless banner above the
  composer, clamped to three lines; the full text stays selectable in the bubble.

## Interaction
- [S-07] Enter sends, Shift+Enter inserts a newline, and Enter that commits an
  IME candidate (`isComposing`) does not send. The send button is disabled on an
  empty composer and becomes a stop button while pending.
- [S-08] "New chat" asks for confirmation when a conversation exists, then
  clears both the in-memory and the persisted transcript.

## Data
- [S-09] Requests go through the Tauri `http_post` command (never webview
  `fetch`): the same SSRF guard and Windows proxy as `http_get`, a 180 s timeout,
  a closed header allow-list, and a 1 MiB body cap. Headers are
  `Content-Type: application/json` plus `Authorization: Bearer <key>`.
- [S-10] The endpoint is normalized before use: a missing scheme becomes
  `https`, an origin-only URL gets `/v1/chat/completions`, a `/v1` base gets
  `/chat/completions`, and a full `/chat/completions` URL is left alone.
- [S-11] The body is `{ model, messages, stream: false }`: the task instructions
  (when set) are the leading `system` message, then the newest 20 stored turns,
  oldest first. Locally-recorded failure bubbles are never replayed.
- [S-12] The reply is read from `choices[0].message.content`; DeepSeek's
  `reasoning_content`, when present, is shown in a collapsible "Reasoning" block
  above the answer. An error body (`{"error":{"message":…}}`) is surfaced as the
  failure text, so "invalid api key" reaches the user instead of a generic error.
- [S-13] Demo mode returns a canned completion from `demo/invoke.ts`, so the
  widget is inspectable without a key.

## Configuration
- [S-14] `provider` ('trae' | 'deepseek'), `endpoint`, `model`, `apiKey`, `task`,
  `systemPrompt`, `headerMode`. DeepSeek defaults to
  `https://api.deepseek.com` + `deepseek-chat`; Trae ships an EMPTY endpoint
  because it publishes no chat API — the user points it at an
  OpenAI-compatible gateway, and the config panel says so (including the
  "Allow private network access" requirement for a local address).
- [S-15] Config sections: Connection (endpoint, model, key) and Task (task name,
  instructions). The API key is a password input and is stored with the widget's
  config in local storage — this device only.

## Persistence
- [S-16] The transcript is stored per widget id under
  `themia-ai-chat:<widgetId>`, versioned, validated on read, and capped at 200
  messages. Corrupt or unknown-schema values read as an empty conversation and
  are logged, never thrown into render.
- [S-17] Writes go through `writeShared`, so a popped-out window and the desktop
  tile converge. While a request is pending the tail of the list is owned by
  this window, so an incoming snapshot is not applied until the turn finishes.
