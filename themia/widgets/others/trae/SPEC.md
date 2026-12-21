# Trae: SPEC

A natural-language, multi-turn task conversation backed by TRAE CLI 2.0
(`traecli exec --json`). The DeepSeek Harness widget shares this interaction
contract through `widgets/others/agent`.

- **[S-01]** The user enters natural language, not shell commands. Submitting
  runs `traecli exec --json --output-last-message <tmp> --sandbox
  workspace-write --ask-for-approval never -` with the task on stdin.
- **[S-02]** The selected working directory is required. Writes are scoped to
  that workspace; the component never requests a sandbox/approval bypass.
- **[S-03]** Assistant text is displayed as conversation bubbles. Tool calls
  and results are compact, collapsible task steps; raw process logs and JSONL
  are never rendered as the answer.
- **[S-04]** The CLI session id is persisted per widget and resumed on the next
  turn while the working directory is unchanged. New conversation clears the
  saved session.
- **[S-05]** Enter submits, Shift+Enter inserts a newline, IME composition does
  not accidentally submit, and only one run per widget is active at a time.
- **[S-06]** Stop kills the active CLI process through `agent_cancel`; timeout,
  missing CLI, login and non-zero-exit failures appear inline.
- **[S-07]** Conversation history persists locally per widget. The final answer
  is recovered through `--output-last-message` even if a CLI update introduces
  unknown JSONL event shapes.
- **[S-08]** Config: CLI path (default `traecli`), required working directory,
  optional model, timeout (default 900 seconds, 30–3600).
