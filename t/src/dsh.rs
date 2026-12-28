//! DeepSeek Harness (`dsh`) headless task runner.
//!
//! The widget submits a natural-language task on stdin and renders the JSONL
//! event stream (`dsh --profile headless --json -`). Nothing here exposes a
//! terminal: stdout is parsed as events, stderr is kept only as a failure
//! diagnostic, and the run is scoped to a workspace-write permission preset.
//!
//! The `headless` profile ships with the account route (`deepseek-account`) and
//! the local credential store switched off, and hard-codes
//! `agent-default-model.provider = deepseek-official`. So without an exported
//! `DEEPSEEK_API_KEY` every task dies with `MISSING_CREDENTIAL`. When no key is
//! present we layer a patch over the profile that re-enables the routes the
//! signed-in web client already uses, which needs no API credit.

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

const MAX_PROMPT_BYTES: usize = 256 * 1024;
const MAX_STDERR_BYTES: usize = 32 * 1024;
const OUTPUT_EVENT: &str = "dsh-output";

/// Values copied from the working `web` profile (`dsh --profile web
/// --dump-config`): the account route for the default model, plus the three
/// plugins the headless layer disables.
const ACCOUNT_PATCH: &str = "\
- id: agent-default-model
  config:
    provider: deepseek-account
    model: deepseek-flash
- id: deepseek-account
  disabled: false
- id: credentials
  disabled: false
- id: authorization
  disabled: false
";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DshOutputPayload {
    run_id: String,
    stream: String,
    line: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DshRunResult {
    success: bool,
    cancelled: bool,
    timed_out: bool,
    exit_code: Option<i32>,
    stderr: String,
}

fn cancellations() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static RUNS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn with_cancellations<T>(f: impl FnOnce(&mut HashMap<String, Arc<AtomicBool>>) -> T) -> T {
    match cancellations().lock() {
        Ok(mut runs) => f(&mut runs),
        // A panic elsewhere must not make Stop unresponsive.
        Err(poisoned) => f(&mut poisoned.into_inner()),
    }
}

struct RunRegistration {
    run_id: String,
}

impl Drop for RunRegistration {
    fn drop(&mut self) {
        let run_id = std::mem::take(&mut self.run_id);
        with_cancellations(|runs| {
            runs.remove(&run_id);
        });
    }
}

/// Stop the active task. The worker notices within 50 ms, kills the process
/// tree and resolves the original `dsh_run` call with `cancelled: true`.
#[tauri::command]
pub fn dsh_cancel(run_id: String) -> bool {
    with_cancellations(|runs| match runs.get(&run_id) {
        Some(flag) => {
            flag.store(true, Ordering::Release);
            true
        }
        None => false,
    })
}

/// An exported key wins: the official API route is what it is for. Only when
/// nobody exported one do we fall back to the signed-in account.
fn has_api_key() -> bool {
    std::env::var("DEEPSEEK_API_KEY")
        .map(|value| !value.trim().is_empty())
        .unwrap_or(false)
}

/// Writes the account patch and returns its path. Rewritten on every run so a
/// hand-edited copy cannot silently drift away from the routes we expect.
fn ensure_account_patch() -> Option<PathBuf> {
    let dir = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Themia");
    if let Err(e) = fs::create_dir_all(&dir) {
        log::warn!(target: "dsh", "could not create {}: {e}", dir.display());
        return None;
    }
    let path = dir.join("dsh-account.yml");
    if let Err(e) = fs::write(&path, ACCOUNT_PATCH) {
        log::warn!(target: "dsh", "could not write {}: {e}", path.display());
        return None;
    }
    Some(path)
}

fn dsh_args(session_id: Option<&str>, patch: Option<&Path>) -> Vec<String> {
    let mut args = vec!["--profile".to_string(), "headless".to_string()];
    // `--patch` is a launcher option, so it has to precede the headless app
    // args (`--json` onwards) or the launcher hands it to the app and drops it.
    if let Some(path) = patch {
        args.push("--patch".to_string());
        args.push(path.to_string_lossy().into_owned());
    }
    args.extend(
        [
            "--json",
            "--permission-mode",
            "workspace-write",
            "--approval-policy",
            "never",
        ]
        .map(str::to_string),
    );
    if let Some(id) = session_id.map(str::trim).filter(|v| !v.is_empty()) {
        args.push("--session-id".to_string());
        args.push(id.to_string());
    }
    // A lone `-` tells headless to read the complete task from stdin.
    args.push("-".to_string());
    args
}

/// npm installs `dsh.cmd`; CreateProcess cannot execute a batch file, so a bare
/// command name is resolved to its shim. A window launched from Explorer (or
/// from a shell whose PATH predates the global npm install) cannot see
/// `%APPDATA%\npm` either, which would fail with `program not found`, so the
/// shim is located on disk first and only the last resort is left to the OS.
#[cfg(target_os = "windows")]
fn resolve_program(program: &str) -> String {
    let trimmed = program.trim();
    let bare = Path::new(trimmed).extension().is_none()
        && !trimmed.contains('/')
        && !trimmed.contains('\\');
    if !bare {
        return trimmed.to_string();
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        candidates.push(PathBuf::from(appdata).join("npm"));
    }
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        candidates.push(
            PathBuf::from(profile)
                .join("AppData")
                .join("Roaming")
                .join("npm"),
        );
    }
    for dir in candidates {
        let shim = dir.join(format!("{trimmed}.cmd"));
        if shim.is_file() {
            return shim.to_string_lossy().into_owned();
        }
    }
    // Nothing on disk: a bare name is a batch shim by convention here, since npm
    // never installs a `.exe`, and a bare `.exe` name still resolves via PATH.
    format!("{trimmed}.cmd")
}

#[cfg(not(target_os = "windows"))]
fn resolve_program(program: &str) -> String {
    program.trim().to_string()
}

fn build_command(program: &str, args: &[String], cwd: Option<&str>) -> Command {
    #[cfg(target_os = "windows")]
    {
        let extension = Path::new(program).extension().and_then(|ext| ext.to_str());
        let is_batch = extension
            .map(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
            .unwrap_or(false);
        if is_batch {
            // Only the executable goes through cmd.exe; the prompt is on stdin,
            // so no user text is ever re-parsed as a command.
            let mut cmd = Command::new("cmd.exe");
            cmd.arg("/D").arg("/S").arg("/C").arg(program).args(args);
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

fn kill_process_tree(child: &mut Child) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let mut taskkill = Command::new("taskkill");
        taskkill
            .arg("/PID")
            .arg(child.id().to_string())
            .arg("/T")
            .arg("/F")
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        taskkill.creation_flags(CREATE_NO_WINDOW);
        match taskkill.status() {
            Ok(status) if status.success() => return Ok(()),
            Ok(status) => {
                log::warn!(target: "dsh", "taskkill exited with {status}; killing directly")
            }
            Err(e) => log::warn!(target: "dsh", "could not run taskkill: {e}; killing directly"),
        }
    }
    child
        .kill()
        .map_err(|e| format!("停止 DeepSeek Harness 失败：{e}"))
}

fn append_stderr(buffer: &mut String, line: &str) {
    buffer.push_str(line);
    buffer.push('\n');
    if buffer.len() > MAX_STDERR_BYTES {
        // Keep the tail (it explains the failure) and cut on a char boundary:
        // slicing mid-character would panic on a Chinese diagnostic.
        let mut cut = buffer.len() / 2;
        while cut < buffer.len() && !buffer.is_char_boundary(cut) {
            cut += 1;
        }
        let tail = buffer[cut..].to_string();
        buffer.clear();
        buffer.push_str("[earlier diagnostics truncated]\n");
        buffer.push_str(&tail);
    }
}

fn drain(rx: &mpsc::Receiver<(bool, String)>, app: &AppHandle, run_id: &str, stderr: &mut String) {
    while let Ok((is_stdout, line)) = rx.try_recv() {
        if is_stdout {
            if line.trim().is_empty() {
                continue;
            }
            let payload = DshOutputPayload {
                run_id: run_id.to_string(),
                stream: "stdout".to_string(),
                line,
            };
            if let Err(e) = app.emit(OUTPUT_EVENT, payload) {
                log::warn!(target: "dsh", "could not deliver dsh event: {e}");
            }
        } else {
            append_stderr(stderr, &line);
        }
    }
}

fn spawn_reader<R: Read + Send + 'static>(
    reader: R,
    is_stdout: bool,
    tx: mpsc::Sender<(bool, String)>,
) -> thread::JoinHandle<()> {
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
                    if tx.send((is_stdout, line)).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    log::warn!(target: "dsh", "reading dsh output failed: {e}");
                    break;
                }
            }
        }
    })
}

fn run_blocking(
    app: AppHandle,
    run_id: String,
    program: String,
    prompt: String,
    cwd: Option<String>,
    session_id: Option<String>,
    timeout_secs: u64,
) -> Result<DshRunResult, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    with_cancellations(|runs| {
        runs.insert(run_id.clone(), cancel.clone());
    });
    let _registration = RunRegistration {
        run_id: run_id.clone(),
    };

    let session = session_id
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    // Resolve once, so the batch-file detection below sees the real `.cmd` path
    // and the error message can name the path we actually tried.
    let program = resolve_program(&program);
    // No exported key means the official route cannot work at all, so hand dsh
    // the account-route patch instead of failing with MISSING_CREDENTIAL.
    let patch = if has_api_key() {
        None
    } else {
        ensure_account_patch()
    };
    let args = dsh_args(session.as_deref(), patch.as_deref());
    let cwd = cwd.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let mut cmd = build_command(&program, &args, cwd.as_deref());
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "无法启动 DeepSeek Harness（{program}）：{e}。请先安装 dsh：npm install -g @deepseek-ai/dsh"
        )
    })?;

    if let Some(mut stdin) = child.stdin.take() {
        if let Err(e) = stdin.write_all(prompt.as_bytes()) {
            let _ = kill_process_tree(&mut child);
            return Err(format!("无法把任务发送给 DeepSeek Harness：{e}"));
        }
        // Dropping stdin closes the pipe: headless only starts after the whole
        // natural-language task has arrived.
    }

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法读取 dsh stdout".to_string())?;
    let stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| "无法读取 dsh stderr".to_string())?;
    let (tx, rx) = mpsc::channel();
    // One sender per reader thread; the local `tx` is consumed by the second
    // call, and `rx` keeps draining until both threads drop their clones.
    let stdout_reader = spawn_reader(stdout, true, tx.clone());
    let stderr_reader = spawn_reader(stderr_pipe, false, tx);

    let deadline = Instant::now() + Duration::from_secs(timeout_secs.clamp(30, 3600));
    let mut cancelled = false;
    let mut timed_out = false;
    let mut kill_requested = false;
    let mut stderr = String::new();
    let status = loop {
        drain(&rx, &app, &run_id, &mut stderr);
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(e) => return Err(format!("等待 DeepSeek Harness 失败：{e}")),
        }
        let stop = cancel.load(Ordering::Acquire);
        let expired = Instant::now() >= deadline;
        if (stop || expired) && !kill_requested {
            cancelled = stop;
            timed_out = !stop && expired;
            kill_process_tree(&mut child)?;
            kill_requested = true;
        }
        thread::sleep(Duration::from_millis(50));
    };

    // Both pipes close with the process, so the readers finish and every event
    // reaches the UI before the promise resolves. Join both: a dropped handle
    // would detach the thread instead of proving it has stopped.
    let stdout_joined = stdout_reader.join();
    let stderr_joined = stderr_reader.join();
    if stdout_joined.is_err() || stderr_joined.is_err() {
        log::warn!(target: "dsh", "a dsh output reader terminated unexpectedly");
    }
    drain(&rx, &app, &run_id, &mut stderr);

    Ok(DshRunResult {
        success: status.success() && !cancelled && !timed_out,
        cancelled,
        timed_out,
        exit_code: status.code(),
        stderr: stderr.trim().to_string(),
    })
}

#[tauri::command]
pub async fn dsh_run(
    app: AppHandle,
    run_id: String,
    program: String,
    prompt: String,
    cwd: Option<String>,
    session_id: Option<String>,
    timeout_secs: u64,
) -> Result<DshRunResult, String> {
    let valid_id = !run_id.is_empty()
        && run_id.len() <= 80
        && run_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !valid_id {
        return Err("任务标识无效".into());
    }
    if prompt.trim().is_empty() {
        return Err("任务内容不能为空".into());
    }
    if prompt.len() > MAX_PROMPT_BYTES {
        return Err("任务内容过长，请拆分后发送".into());
    }
    if program.trim().is_empty() {
        return Err("dsh 可执行文件路径不能为空".into());
    }

    tauri::async_runtime::spawn_blocking(move || {
        run_blocking(app, run_id, program, prompt, cwd, session_id, timeout_secs)
    })
    .await
    .map_err(|e| format!("任务线程失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_task_uses_headless_json_workspace_and_stdin_marker() {
        let args = dsh_args(None, None);
        assert_eq!(args[0], "--profile");
        assert_eq!(args[1], "headless");
        assert!(args.contains(&"--json".to_string()));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--permission-mode" && w[1] == "workspace-write"));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--approval-policy" && w[1] == "never"));
        assert!(!args.contains(&"--session-id".to_string()));
        assert!(!args.contains(&"--patch".to_string()));
        assert_eq!(args.last().map(String::as_str), Some("-"));
    }

    #[test]
    fn resumed_task_places_session_id_before_stdin_marker() {
        let args = dsh_args(Some("session-1"), None);
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--session-id" && w[1] == "session-1"));
        assert_eq!(args[args.len() - 3], "--session-id");
        assert_eq!(args[args.len() - 2], "session-1");
        assert_eq!(args.last().map(String::as_str), Some("-"));
    }

    #[test]
    fn blank_session_id_starts_a_new_conversation() {
        let args = dsh_args(Some("   "), None);
        assert!(!args.contains(&"--session-id".to_string()));
    }

    #[test]
    fn account_patch_is_a_launcher_option_ahead_of_the_app_args() {
        let path = PathBuf::from("/tmp/dsh-account.yml");
        let args = dsh_args(None, Some(&path));
        assert_eq!(args[0], "--profile");
        assert_eq!(args[1], "headless");
        assert_eq!(args[2], "--patch");
        assert_eq!(args[3], "/tmp/dsh-account.yml");
        // `--json` is the first app arg: the launcher drops options after it.
        assert_eq!(args[4], "--json");
        assert_eq!(args.last().map(String::as_str), Some("-"));
    }

    #[test]
    fn account_patch_reenables_what_headless_switches_off() {
        for needle in [
            "provider: deepseek-account",
            "model: deepseek-flash",
            "id: deepseek-account",
            "id: credentials",
            "id: authorization",
            "disabled: false",
        ] {
            assert!(ACCOUNT_PATCH.contains(needle), "patch is missing {needle}");
        }
        assert!(!ACCOUNT_PATCH.contains('\t'));
    }

    #[test]
    fn stderr_truncation_keeps_utf8_intact() {
        let mut buffer = String::new();
        for _ in 0..4000 {
            append_stderr(&mut buffer, "错误信息：依赖安装失败，请重试");
        }
        assert!(buffer.contains("truncated"));
        // A String is always valid UTF-8; reaching this line proves the cut did
        // not land inside a multi-byte character.
        assert!(buffer.len() < MAX_STDERR_BYTES + 256);
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn resolve_program_keeps_paths_and_shims_bare_names() {
        assert_eq!(resolve_program(r"C:\Tools\dsh.exe"), r"C:\Tools\dsh.exe");
        assert_eq!(resolve_program("dsh.cmd"), "dsh.cmd");
        // Not installed anywhere on the test machine: fall back to the shim name
        // so the OS search still has a chance.
        assert_eq!(
            resolve_program("themia-no-such-cli-xyz"),
            "themia-no-such-cli-xyz.cmd"
        );
    }
}
