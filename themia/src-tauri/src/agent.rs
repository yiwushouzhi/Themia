//! Local natural-language Agent processes (TRAE CLI and DeepSeek Harness).
//!
//! The widget never exposes a terminal. It submits natural language on stdin,
//! receives newline-delimited JSON events on stdout, and turns those events into
//! conversation messages. Both providers run with workspace-scoped write access
//! rather than an unrestricted sandbox bypass.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

const MAX_PROMPT_BYTES: usize = 256 * 1024;
const MAX_STDERR_BYTES: usize = 64 * 1024;
const AGENT_OUTPUT_EVENT: &str = "agent-output";

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum AgentProvider {
    Trae,
    DeepseekHarness,
}

impl AgentProvider {
    fn display_name(self) -> &'static str {
        match self {
            Self::Trae => "TRAE CLI",
            Self::DeepseekHarness => "DeepSeek Harness",
        }
    }

    fn install_hint(self) -> &'static str {
        match self {
            Self::Trae => {
                "请先安装并登录 TRAE CLI 2.0：irm https://trae.cn/trae-cli/install_v2.ps1 | iex"
            }
            Self::DeepseekHarness => {
                "请先安装 DeepSeek Harness（npm install -g @deepseek-ai/dsh）并配置模型"
            }
        }
    }
}

#[derive(Clone, Copy)]
enum OutputStream {
    Stdout,
    Stderr,
}

impl OutputStream {
    fn as_str(self) -> &'static str {
        match self {
            Self::Stdout => "stdout",
            Self::Stderr => "stderr",
        }
    }
}

struct LineMessage {
    stream: OutputStream,
    line: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentOutputPayload {
    run_id: String,
    stream: String,
    line: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunResult {
    success: bool,
    cancelled: bool,
    timed_out: bool,
    exit_code: Option<i32>,
    stderr: String,
    /// TRAE writes its exact final assistant message to this file. DeepSeek
    /// Harness supplies the same information in its `final` JSON event.
    final_text: Option<String>,
}

fn cancellations() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static RUNS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn set_cancelled(run_id: &str, cancelled: bool) -> bool {
    match cancellations().lock() {
        Ok(runs) => {
            if let Some(flag) = runs.get(run_id) {
                flag.store(cancelled, Ordering::Release);
                true
            } else {
                false
            }
        }
        Err(poisoned) => {
            let runs = poisoned.into_inner();
            if let Some(flag) = runs.get(run_id) {
                flag.store(cancelled, Ordering::Release);
                true
            } else {
                false
            }
        }
    }
}

struct RunRegistration {
    run_id: String,
}

impl Drop for RunRegistration {
    fn drop(&mut self) {
        match cancellations().lock() {
            Ok(mut runs) => {
                runs.remove(&self.run_id);
            }
            Err(poisoned) => {
                poisoned.into_inner().remove(&self.run_id);
            }
        }
    }
}

/// Stop the active process for a run. The worker observes the flag within 50ms,
/// kills the child and resolves the original `agent_run` call with
/// `cancelled: true`; there is no second conversation/result path.
#[tauri::command]
pub fn agent_cancel(run_id: String) -> bool {
    set_cancelled(&run_id, true)
}

fn agent_args(
    provider: AgentProvider,
    model: Option<&str>,
    session_id: Option<&str>,
    trae_output: Option<&Path>,
) -> Vec<String> {
    let mut args = Vec::new();
    match provider {
        AgentProvider::Trae => {
            args.extend(["exec".into(), "--json".into()]);
            if let Some(path) = trae_output {
                args.push("--output-last-message".into());
                args.push(path.to_string_lossy().into_owned());
            }
            args.extend([
                "--sandbox".into(),
                "workspace-write".into(),
                "--ask-for-approval".into(),
                "never".into(),
                "--skip-git-repo-check".into(),
            ]);
            if let Some(model) = model.map(str::trim).filter(|v| !v.is_empty()) {
                args.extend(["--model".into(), model.into()]);
            }
            if let Some(id) = session_id.map(str::trim).filter(|v| !v.is_empty()) {
                args.push(format!("--resume={id}"));
            }
        }
        AgentProvider::DeepseekHarness => {
            args.extend([
                "headless".into(),
                "--json".into(),
                "--permission-mode".into(),
                "workspace-write".into(),
                "--approval-policy".into(),
                "never".into(),
            ]);
            if let Some(id) = session_id.map(str::trim).filter(|v| !v.is_empty()) {
                args.extend(["--session-id".into(), id.into()]);
            }
        }
    }
    // Both CLIs read the complete task from stdin when the positional task is
    // `-`. This avoids command-line length limits, quoting bugs and shell
    // interpretation of the user's natural-language prompt.
    args.push("-".into());
    args
}

fn provider_command(program: &str, args: &[String], cwd: Option<&str>) -> Command {
    #[cfg(target_os = "windows")]
    {
        let extension = Path::new(program).extension().and_then(|ext| ext.to_str());
        let is_default_batch = extension.is_none() && matches!(program, "traecli" | "dsh");
        let is_batch = is_default_batch
            || extension
                .map(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
                .unwrap_or(false);
        if is_batch {
            // The official TRAE installer creates traecli.cmd (wrapping
            // traex.exe); npm creates dsh.cmd. CreateProcess cannot execute a
            // batch file directly, so use cmd.exe. Only the executable path is
            // passed through cmd, never the prompt.
            let batch_program = if is_default_batch {
                format!("{program}.cmd")
            } else {
                program.to_string()
            };
            let mut cmd = Command::new("cmd.exe");
            cmd.arg("/D")
                .arg("/S")
                .arg("/C")
                .arg(batch_program)
                .args(args);
            if let Some(dir) = cwd {
                cmd.current_dir(dir);
            }
            return cmd;
        }
    }

    let mut cmd = Command::new(program);
    cmd.args(args);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd
}

fn spawn_line_reader<R>(
    reader: R,
    stream: OutputStream,
    tx: mpsc::Sender<LineMessage>,
) -> thread::JoinHandle<()>
where
    R: Read + Send + 'static,
{
    thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut bytes = Vec::new();
        loop {
            bytes.clear();
            match reader.read_until(b'\n', &mut bytes) {
                Ok(0) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&bytes)
                        .trim_end_matches(['\r', '\n'])
                        .to_string();
                    if tx.send(LineMessage { stream, line }).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    log::warn!(target: "agent", "failed reading agent output: {e}");
                    break;
                }
            }
        }
    })
}

fn append_stderr(buffer: &mut String, line: &str) {
    buffer.push_str(line);
    buffer.push('\n');
    if buffer.len() > MAX_STDERR_BYTES {
        // Clearing is preferable to slicing at an arbitrary byte, which could
        // split UTF-8. The next diagnostics remain intact and the UI adds its
        // own concise failure message before this optional detail.
        buffer.clear();
        buffer.push_str("[earlier diagnostics truncated]\n");
    }
}

fn drain_messages(
    rx: &mpsc::Receiver<LineMessage>,
    app: &AppHandle,
    run_id: &str,
    stderr: &mut String,
) {
    while let Ok(message) = rx.try_recv() {
        match message.stream {
            OutputStream::Stdout => {
                if message.line.trim().is_empty() {
                    continue;
                }
                let payload = AgentOutputPayload {
                    run_id: run_id.to_string(),
                    stream: OutputStream::Stdout.as_str().to_string(),
                    line: message.line,
                };
                if let Err(e) = app.emit(AGENT_OUTPUT_EVENT, payload) {
                    log::warn!(target: "agent", "could not deliver agent event: {e}");
                }
            }
            OutputStream::Stderr => append_stderr(stderr, &message.line),
        }
    }
}

fn kill_agent_process_tree(child: &mut Child) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        // npm's dsh.cmd and similar launchers are only the outer process. Ask
        // Windows to terminate the whole tree so Stop never leaves a Node agent
        // modifying the workspace in the background.
        let mut taskkill = Command::new("taskkill");
        taskkill
            .arg("/PID")
            .arg(child.id().to_string())
            .arg("/T")
            .arg("/F")
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        taskkill.creation_flags(CREATE_NO_WINDOW);
        match taskkill.status() {
            Ok(status) if status.success() => return Ok(()),
            Ok(status) => {
                log::warn!(target: "agent", "taskkill failed with {status}; trying direct kill")
            }
            Err(e) => {
                log::warn!(target: "agent", "could not run taskkill: {e}; trying direct kill")
            }
        }
    }
    child
        .kill()
        .map_err(|e| format!("停止 Agent 进程失败：{e}"))
}

fn wait_for_exit(
    child: &mut Child,
    rx: &mpsc::Receiver<LineMessage>,
    app: &AppHandle,
    run_id: &str,
    cancel: &AtomicBool,
    timeout: Duration,
) -> Result<(std::process::ExitStatus, bool, bool, String), String> {
    let deadline = Instant::now() + timeout;
    let mut cancelled = false;
    let mut timed_out = false;
    let mut kill_requested = false;
    let mut stderr = String::new();

    loop {
        drain_messages(rx, app, run_id, &mut stderr);
        match child.try_wait() {
            Ok(Some(status)) => return Ok((status, cancelled, timed_out, stderr)),
            Ok(None) => {}
            Err(e) => return Err(format!("等待 Agent 进程失败：{e}")),
        }

        let should_cancel = cancel.load(Ordering::Acquire);
        let should_timeout = Instant::now() >= deadline;
        if (should_cancel || should_timeout) && !kill_requested {
            cancelled = should_cancel;
            timed_out = !should_cancel && should_timeout;
            kill_agent_process_tree(child)?;
            kill_requested = true;
        }

        thread::sleep(Duration::from_millis(50));
    }
}

fn read_final_text(path: Option<&Path>) -> Option<String> {
    let path = path?;
    match std::fs::read_to_string(path) {
        Ok(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => {
            log::warn!(target: "agent", "could not read final agent message: {e}");
            None
        }
    }
}

fn remove_temp_file(path: &Path) {
    if let Err(e) = std::fs::remove_file(path) {
        if e.kind() != std::io::ErrorKind::NotFound {
            log::warn!(target: "agent", "could not remove temporary agent output: {e}");
        }
    }
}

fn run_agent_blocking(
    app: AppHandle,
    run_id: String,
    provider: AgentProvider,
    program: String,
    prompt: String,
    cwd: Option<String>,
    model: Option<String>,
    session_id: Option<String>,
    timeout_secs: u64,
) -> Result<AgentRunResult, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    match cancellations().lock() {
        Ok(mut runs) => {
            runs.insert(run_id.clone(), cancel.clone());
        }
        Err(poisoned) => {
            poisoned.into_inner().insert(run_id.clone(), cancel.clone());
        }
    }
    let _registration = RunRegistration {
        run_id: run_id.clone(),
    };

    let trae_output = match provider {
        AgentProvider::Trae => {
            Some(std::env::temp_dir().join(format!("themia-trae-{}.txt", uuid::Uuid::new_v4())))
        }
        AgentProvider::DeepseekHarness => None,
    };
    let args = agent_args(
        provider,
        model.as_deref(),
        session_id.as_deref(),
        trae_output.as_deref(),
    );
    let cwd = cwd
        .map(|value| value.trim().to_string())
        .filter(|v| !v.is_empty());
    let mut cmd = provider_command(&program, &args, cwd.as_deref());
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => {
            if let Some(path) = trae_output.as_deref() {
                remove_temp_file(path);
            }
            return Err(format!(
                "无法启动 {}（{}）：{e}。{}",
                provider.display_name(),
                program,
                provider.install_hint()
            ));
        }
    };

    if let Some(mut stdin) = child.stdin.take() {
        if let Err(e) = stdin.write_all(prompt.as_bytes()) {
            let _ = child.kill();
            if let Some(path) = trae_output.as_deref() {
                remove_temp_file(path);
            }
            return Err(format!("无法把任务发送给 Agent：{e}"));
        }
        // Dropping stdin signals EOF; both CLIs only start after the complete
        // natural-language task has been received.
    }

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法读取 Agent stdout".to_string())?;
    let stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| "无法读取 Agent stderr".to_string())?;
    let (tx, rx) = mpsc::channel();
    let stdout_reader = spawn_line_reader(stdout, OutputStream::Stdout, tx.clone());
    let stderr_reader = spawn_line_reader(stderr_pipe, OutputStream::Stderr, tx);
    drop(tx);

    let timeout = Duration::from_secs(timeout_secs.clamp(30, 3600));
    let result = wait_for_exit(&mut child, &rx, &app, &run_id, cancel.as_ref(), timeout);

    // Process exit closes both pipes, so the readers finish and every event
    // emitted before the final response is drained before the promise resolves.
    let stdout_result = stdout_reader.join();
    let stderr_result = stderr_reader.join();
    if stdout_result.is_err() || stderr_result.is_err() {
        log::warn!(target: "agent", "an agent output reader terminated unexpectedly");
    }

    let (status, cancelled, timed_out, mut stderr) = result?;
    drain_messages(&rx, &app, &run_id, &mut stderr);
    let final_text = read_final_text(trae_output.as_deref());
    if let Some(path) = trae_output.as_deref() {
        remove_temp_file(path);
    }

    Ok(AgentRunResult {
        success: status.success() && !cancelled && !timed_out,
        cancelled,
        timed_out,
        exit_code: status.code(),
        stderr: stderr.trim().to_string(),
        final_text,
    })
}

#[tauri::command]
pub async fn agent_run(
    app: AppHandle,
    run_id: String,
    provider: AgentProvider,
    program: String,
    prompt: String,
    cwd: Option<String>,
    model: Option<String>,
    session_id: Option<String>,
    timeout_secs: u64,
) -> Result<AgentRunResult, String> {
    if run_id.is_empty()
        || run_id.len() > 80
        || !run_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Agent run id 格式无效".into());
    }
    if prompt.trim().is_empty() {
        return Err("任务内容不能为空".into());
    }
    if prompt.len() > MAX_PROMPT_BYTES {
        return Err("任务内容过长，请拆分后发送".into());
    }
    if program.trim().is_empty() {
        return Err("Agent 可执行文件路径不能为空".into());
    }

    tauri::async_runtime::spawn_blocking(move || {
        run_agent_blocking(
            app,
            run_id,
            provider,
            program,
            prompt,
            cwd,
            model,
            session_id,
            timeout_secs,
        )
    })
    .await
    .map_err(|e| format!("Agent 工作线程失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trae_exec_uses_json_workspace_and_session_without_disabling_sandbox() {
        let args = agent_args(
            AgentProvider::Trae,
            Some("model-x"),
            Some("session-1"),
            Some(Path::new("C:/tmp/final.txt")),
        );
        assert_eq!(args[0], "exec");
        assert!(args.contains(&"--json".into()));
        assert!(args
            .windows(2)
            .any(|v| v == ["--sandbox", "workspace-write"]));
        assert!(args
            .windows(2)
            .any(|v| v == ["--ask-for-approval", "never"]));
        assert!(args.windows(2).any(|v| v == ["--model", "model-x"]));
        assert!(args.contains(&"--resume=session-1".into()));
        assert_eq!(args.last().map(String::as_str), Some("-"));
        assert!(!args.iter().any(|v| v.contains("danger-full-access")));
        assert!(!args.iter().any(|v| v.contains("bypass")));
    }

    #[test]
    fn dsh_headless_uses_json_and_exact_session_flag() {
        let args = agent_args(
            AgentProvider::DeepseekHarness,
            None,
            Some("session-2"),
            None,
        );
        assert_eq!(args[0], "headless");
        assert!(args.contains(&"--json".into()));
        assert!(args
            .windows(2)
            .any(|v| v == ["--permission-mode", "workspace-write"]));
        assert!(args.windows(2).any(|v| v == ["--approval-policy", "never"]));
        assert!(args.windows(2).any(|v| v == ["--session-id", "session-2"]));
        assert_eq!(args.last().map(String::as_str), Some("-"));
    }
}
