# DeepSeek Harness: SPEC

A natural-language, multi-turn task conversation backed by DeepSeek Harness
(`dsh --profile headless`). The user describes a task; the agent plans, calls
tools in the selected workspace, and reports back in the widget. No terminal
UI is exposed.

- **[S-01]** Submitting runs `dsh --profile headless --json --permission-mode
  workspace-write --approval-policy never -` with the task on stdin. A lone `-`
  is what makes headless read the complete prompt from the pipe.
- **[S-02]** The task workspace is required. It is the process cwd and the
  `workspace-write` root; the widget never requests `danger-full-access` or
  `--yolo`.
- **[S-03]** stdout is parsed as the JSONL event stream (`session`, `thinking`,
  `text`, `tool_call`, `tool_result`, `final`, `error`). stderr is a diagnostic
  only. Non-JSON lines, unknown event types and malformed payloads never render
  as an answer.
- **[S-04]** Assistant text renders as conversation bubbles. Tool calls are
  compact collapsible steps paired to their results by `callId`; the final
  answer comes from the `final` event, which is authoritative over streamed
  step text.
- **[S-05]** The `session` id is persisted per widget and passed back as
  `--session-id` on the next turn while the workspace is unchanged. Changing
  the workspace starts a new conversation; "New conversation" clears the
  session.
- **[S-06]** Enter submits, Shift+Enter inserts a newline, IME composition does
  not submit, and only one task runs per widget at a time.
- **[S-07]** Stop calls `dsh_cancel`, which terminates the process tree
  (`taskkill /T` on Windows, so the Node child dies with the `dsh.cmd` shim).
  Timeout, missing CLI, exit failures and model errors appear inline.
- **[S-08]** Conversation history persists per widget with a schema version;
  a corrupt entry becomes an empty conversation plus an error log.
- **[S-09]** Config: CLI path (default `dsh`), required workspace, timeout
  (default 900 s, 30–3600). The widget never stores an API key; headless reads
  `DEEPSEEK_API_KEY` from the launch environment, `<cwd>/.env`, or
  `$DSH_HOME/.env`.
