use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCliInfo {
    pub provider: String, // "claude" | "codex" | "agy"
    pub display_name: String,
    pub executable_name: String,
    pub installed: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentHistoryItem {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCliRunRequest {
    pub turn_id: String,
    pub provider: String, // "claude" | "codex" | "agy"
    pub model: Option<String>,
    pub effort: Option<String>,
    pub request: String,
    pub project_snapshot: String,
    pub history: Vec<AgentHistoryItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCliStreamEvent {
    pub turn_id: String,
    pub kind: String, // "activity" | "message" | "done" | "error"
    pub activity_kind: Option<String>, // "thinking" | "tool" | "writing"
    pub title: Option<String>,
    pub detail: Option<String>,
    pub text: Option<String>,
}

pub struct ActiveCliHandle {
    pub turn_id: String,
    pub child: Arc<Mutex<Option<Child>>>,
}

fn build_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut seen = HashSet::new();
    let mut push_dir = |p: PathBuf| {
        if p.as_os_str().is_empty() {
            return;
        }
        let key = p.to_string_lossy().to_ascii_lowercase();
        if seen.insert(key) {
            dirs.push(p);
        }
    };

    if let Ok(appdata) = std::env::var("APPDATA") {
        push_dir(PathBuf::from(&appdata).join("npm"));
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        push_dir(PathBuf::from(&local).join("Programs"));
        push_dir(PathBuf::from(&local).join("Microsoft").join("WinGet").join("Links"));
        push_dir(PathBuf::from(&local).join("pnpm"));
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        push_dir(PathBuf::from(&profile).join(".local").join("bin"));
        push_dir(PathBuf::from(&profile).join(".claude").join("local"));
        push_dir(PathBuf::from(&profile).join(".bun").join("bin"));
        push_dir(PathBuf::from(&profile).join(".volta").join("bin"));
        push_dir(PathBuf::from(&profile).join(".npm-global").join("bin"));
        push_dir(PathBuf::from(&profile).join("scoop").join("shims"));
    }
    if let Ok(path_env) = std::env::var("PATH") {
        let sep = if cfg!(target_os = "windows") { ';' } else { ':' };
        for part in path_env.split(sep) {
            let trimmed = part.trim();
            if !trimmed.is_empty() {
                push_dir(PathBuf::from(trimmed));
            }
        }
    }
    dirs
}

fn resolve_executable(name: &str) -> Option<PathBuf> {
    let exts: &[&str] = if cfg!(target_os = "windows") {
        &[".exe", ".cmd", ".bat", ""]
    } else {
        &[""]
    };
    for dir in build_search_dirs() {
        for ext in exts {
            let candidate = dir.join(format!("{}{}", name, ext));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn make_command(exe: &Path, args: &[String]) -> Command {
    let is_cmd_script = exe
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
        .unwrap_or(false);

    let mut cmd = if cfg!(target_os = "windows") && is_cmd_script {
        let mut c = Command::new("cmd.exe");
        c.arg("/C").arg(exe);
        c.args(args);
        c
    } else {
        let mut c = Command::new(exe);
        c.args(args);
        c
    };

    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn extract_semver(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            let mut dots = 0;
            while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') {
                if bytes[i] == b'.' {
                    dots += 1;
                }
                i += 1;
            }
            let cand = text[start..i].trim_end_matches('.');
            if dots >= 1 && cand.contains('.') {
                return Some(cand.to_string());
            }
        } else {
            i += 1;
        }
    }
    None
}

fn probe_cli_version(exe: &Path) -> Option<String> {
    let mut cmd = make_command(exe, &["--version".to_string()]);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let output = cmd.output().ok()?;
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    extract_semver(&combined)
}

pub fn detect_agent_clis() -> Vec<AgentCliInfo> {
    let specs = [
        ("claude", "Claude Code", "claude"),
        ("codex", "Codex", "codex"),
        ("agy", "Antigravity CLI", "agy"),
    ];
    specs
        .iter()
        .map(|(provider, display_name, bin)| {
            let resolved = resolve_executable(bin);
            let version = resolved.as_deref().and_then(probe_cli_version);
            AgentCliInfo {
                provider: (*provider).to_string(),
                display_name: (*display_name).to_string(),
                executable_name: (*bin).to_string(),
                installed: resolved.is_some(),
                path: resolved.map(|p| p.to_string_lossy().to_string()),
                version,
            }
        })
        .collect()
}

fn agent_workspace_dir() -> PathBuf {
    let base = if let Ok(local) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(local).join("DogSC").join("agent-workspace")
    } else {
        std::env::temp_dir().join("dogsc-agent-workspace")
    };
    let _ = fs::create_dir_all(&base);
    base
}

fn toml_quoted(raw: &str) -> String {
    let escaped = raw.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{}\"", escaped)
}

fn build_history_block(history: &[AgentHistoryItem]) -> String {
    if history.is_empty() {
        return String::new();
    }
    let mut out = String::from("Previous conversation in DogSC (complete history):\n");
    for item in history {
        let label = if item.role == "user" { "User" } else { "Assistant" };
        out.push_str(label);
        out.push_str(": ");
        out.push_str(&item.content);
        out.push('\n');
    }
    out.push('\n');
    out
}

fn build_system_briefing(project_snapshot: &str) -> String {
    format!(
        "{}\n\n{}\n",
        crate::mcp_server::dogsc_skill_instructions(),
        project_snapshot
    )
}

fn emit_cli_event(app: &AppHandle, event: AgentCliStreamEvent) {
    if let Some(editor) = app.get_webview_window("editor") {
        let _ = editor.emit("dogsc-cli-event", event);
    }
}

pub fn kill_child_process(child_arc: &Arc<Mutex<Option<Child>>>) {
    if let Ok(mut guard) = child_arc.lock() {
        if let Some(mut child) = guard.take() {
            let pid = child.id();
            #[cfg(target_os = "windows")]
            {
                let mut tk = Command::new("taskkill");
                tk.args(["/F", "/T", "/PID", &pid.to_string()])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .creation_flags(CREATE_NO_WINDOW);
                let _ = tk.status();
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

pub fn spawn_agent_cli_turn(
    app: AppHandle,
    req: AgentCliRunRequest,
) -> Result<ActiveCliHandle, String> {
    let bin_name = match req.provider.as_str() {
        "claude" => "claude",
        "codex" => "codex",
        "agy" => "agy",
        other => return Err(format!("不支持的 CLI 引擎: {}", other)),
    };
    let executable = resolve_executable(bin_name).ok_or_else(|| {
        format!(
            "本机未找到 {} CLI，请先安装并确保其在 PATH 中。",
            bin_name
        )
    })?;

    let self_exe = std::env::current_exe()
        .map_err(|e| format!("无法获取 DogSC 可执行文件路径: {}", e))?;
    let self_exe_str = self_exe.to_string_lossy().to_string();
    let workspace = agent_workspace_dir();
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    let system_briefing = build_system_briefing(&req.project_snapshot);
    let history_block = build_history_block(&req.history);

    let mut temp_files_to_clean: Vec<PathBuf> = Vec::new();
    let mut codex_reply_file: Option<PathBuf> = None;

    let (args, stdin_payload, extra_env): (Vec<String>, String, Vec<(&str, &str)>) =
        match req.provider.as_str() {
            "claude" => {
                // Exact upstream runClaude flags & turn-scoped MCP config
                let cfg_path = workspace.join(format!(".dogsc-mcp-{}.json", stamp));
                let cfg_json = json!({
                    "mcpServers": {
                        "dogsc": {
                            "type": "stdio",
                            "command": self_exe_str,
                            "args": ["--mcp-stdio"]
                        }
                    }
                });
                fs::write(
                    &cfg_path,
                    serde_json::to_string_pretty(&cfg_json).unwrap_or_default(),
                )
                .map_err(|e| format!("写入 Claude MCP 配置失败: {}", e))?;
                temp_files_to_clean.push(cfg_path.clone());

                let model = req
                    .model
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("sonnet");
                let mut a = vec![
                    "-p".to_string(),
                    "--output-format".to_string(),
                    "stream-json".to_string(),
                    "--verbose".to_string(),
                    "--include-partial-messages".to_string(),
                    "--no-session-persistence".to_string(),
                    "--strict-mcp-config".to_string(),
                    "--mcp-config".to_string(),
                    cfg_path.to_string_lossy().to_string(),
                    "--append-system-prompt".to_string(),
                    system_briefing,
                    "--permission-mode".to_string(),
                    "acceptEdits".to_string(),
                    "--allowedTools".to_string(),
                    "mcp__dogsc".to_string(),
                    "Read".to_string(),
                    "Write".to_string(),
                    "Edit".to_string(),
                    "Glob".to_string(),
                    "Grep".to_string(),
                    "WebSearch".to_string(),
                    "WebFetch".to_string(),
                    "--model".to_string(),
                    model.to_string(),
                ];
                if let Some(eff) = req.effort.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    a.push("--effort".to_string());
                    a.push(eff.to_string());
                }
                let prompt = format!("{}Current user request:\n{}", history_block, req.request);
                (a, prompt, vec![("MCP_TOOL_TIMEOUT", "900000")])
            }
            "codex" => {
                // Exact upstream runCodex flags
                let reply_path = std::env::temp_dir().join(format!("dogsc-codex-{}.txt", stamp));
                codex_reply_file = Some(reply_path.clone());
                temp_files_to_clean.push(reply_path.clone());

                let mut a = vec![
                    "--search".to_string(),
                    "exec".to_string(),
                    "--json".to_string(),
                    "--skip-git-repo-check".to_string(),
                    "--ignore-user-config".to_string(),
                    "--ephemeral".to_string(),
                    "--cd".to_string(),
                    workspace.to_string_lossy().to_string(),
                    "--sandbox".to_string(),
                    "workspace-write".to_string(),
                    "-c".to_string(),
                    format!("mcp_servers.dogsc.command={}", toml_quoted(&self_exe_str)),
                    "-c".to_string(),
                    "mcp_servers.dogsc.args=[\"--mcp-stdio\"]".to_string(),
                    "-c".to_string(),
                    "mcp_servers.dogsc.default_tools_approval_mode=\"approve\"".to_string(),
                    "-c".to_string(),
                    "mcp_servers.dogsc.tool_timeout_sec=900".to_string(),
                    "--output-last-message".to_string(),
                    reply_path.to_string_lossy().to_string(),
                ];
                if let Some(model) = req.model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    a.push("-c".to_string());
                    a.push(format!("model={}", toml_quoted(model)));
                }
                if let Some(eff) = req.effort.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    a.push("-c".to_string());
                    a.push(format!("model_reasoning_effort={}", toml_quoted(eff)));
                }
                a.push("-".to_string());

                let prompt = format!(
                    "{}\n\n{}User request:\n{}",
                    system_briefing, history_block, req.request
                );
                (a, prompt, vec![])
            }
            _ => {
                // Exact upstream runAntigravity (`agy`) flags & .agents/mcp_config.json
                let agents_dir = workspace.join(".agents");
                let _ = fs::create_dir_all(&agents_dir);
                let cfg_path = agents_dir.join("mcp_config.json");
                let cfg_json = json!({
                    "mcpServers": {
                        "dogsc": {
                            "command": self_exe_str,
                            "args": ["--mcp-stdio"],
                            "timeoutSeconds": 900
                        }
                    }
                });
                fs::write(
                    &cfg_path,
                    serde_json::to_string_pretty(&cfg_json).unwrap_or_default(),
                )
                .map_err(|e| format!("写入 Antigravity MCP 配置失败: {}", e))?;

                let mut a = vec![
                    "--input-format".to_string(),
                    "stream-json".to_string(),
                    "--output-format".to_string(),
                    "stream-json".to_string(),
                    "--dangerously-skip-permissions".to_string(),
                ];
                if let Some(model) = req.model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    a.push("--model".to_string());
                    a.push(model.to_string());
                }
                if let Some(eff) = req.effort.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    a.push("--effort".to_string());
                    a.push(eff.to_string());
                }
                let prompt = format!(
                    "{}\n\n{}Current user request:\n{}",
                    system_briefing, history_block, req.request
                );
                // Antigravity stream-json input envelope
                let input_line = json!({
                    "type": "user",
                    "message": { "role": "user", "content": prompt }
                })
                .to_string()
                    + "\n";
                (a, input_line, vec![])
            }
        };

    let mut cmd = make_command(&executable, &args);
    cmd.current_dir(&workspace)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in extra_env {
        cmd.env(k, v);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 {} CLI 失败: {}", bin_name, e))?;

    if let Some(mut stdin) = child.stdin.take() {
        let payload_bytes = stdin_payload.into_bytes();
        thread::spawn(move || {
            let _ = stdin.write_all(&payload_bytes);
            let _ = stdin.flush();
        });
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let child_arc = Arc::new(Mutex::new(Some(child)));
    let child_for_wait = Arc::clone(&child_arc);

    let turn_id = req.turn_id.clone();
    let provider = req.provider.clone();

    thread::spawn(move || {
        let stderr_buf = Arc::new(Mutex::new(String::new()));
        let stderr_clone = Arc::clone(&stderr_buf);
        let err_thread = stderr.map(|err_pipe| {
            thread::spawn(move || {
                for line in BufReader::new(err_pipe).lines().flatten() {
                    if let Ok(mut guard) = stderr_clone.lock() {
                        guard.push_str(&line);
                        guard.push('\n');
                    }
                }
            })
        });

        let mut last_assistant_text = String::new();
        let mut final_result_text: Option<String> = None;
        let mut result_is_error = false;

        if let Some(out_pipe) = stdout {
            for line in BufReader::new(out_pipe).lines().flatten() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(ev) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                let ev_type = ev.get("type").and_then(|v| v.as_str()).unwrap_or("");

                match provider.as_str() {
                    "claude" => match ev_type {
                        "stream_event" => {
                            let inner = ev.get("event").unwrap_or(&Value::Null);
                            let delta = inner.get("delta").unwrap_or(&Value::Null);
                            let block = inner.get("content_block").unwrap_or(&Value::Null);
                            if let Some(th) = delta.get("thinking").and_then(|v| v.as_str()) {
                                if !th.is_empty() {
                                    emit_cli_event(
                                        &app,
                                        AgentCliStreamEvent {
                                            turn_id: turn_id.clone(),
                                            kind: "activity".to_string(),
                                            activity_kind: Some("thinking".to_string()),
                                            title: Some("正在思考".to_string()),
                                            detail: Some(th.to_string()),
                                            text: None,
                                        },
                                    );
                                }
                            } else if block.get("type").and_then(|v| v.as_str()) == Some("tool_use")
                            {
                                let tname = block
                                    .get("name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("tool");
                                emit_cli_event(
                                    &app,
                                    AgentCliStreamEvent {
                                        turn_id: turn_id.clone(),
                                        kind: "activity".to_string(),
                                        activity_kind: Some("tool".to_string()),
                                        title: Some(format!("调用工具 {}", tname)),
                                        detail: None,
                                        text: None,
                                    },
                                );
                            }
                        }
                        "assistant" => {
                            if let Some(arr) = ev
                                .pointer("/message/content")
                                .and_then(|v| v.as_array())
                            {
                                for part in arr {
                                    if part.get("type").and_then(|v| v.as_str()) == Some("text") {
                                        if let Some(txt) = part.get("text").and_then(|v| v.as_str())
                                        {
                                            let clean = txt.trim();
                                            if !clean.is_empty() {
                                                last_assistant_text = clean.to_string();
                                                emit_cli_event(
                                                    &app,
                                                    AgentCliStreamEvent {
                                                        turn_id: turn_id.clone(),
                                                        kind: "message".to_string(),
                                                        activity_kind: None,
                                                        title: None,
                                                        detail: None,
                                                        text: Some(clean.to_string()),
                                                    },
                                                );
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        "result" => {
                            final_result_text =
                                ev.get("result").and_then(|v| v.as_str()).map(str::to_string);
                            result_is_error =
                                ev.get("is_error").and_then(|v| v.as_bool()).unwrap_or(false);
                        }
                        _ => {}
                    },
                    "codex" => {
                        if ev_type == "item.started" || ev_type == "item.updated" {
                            if let Some(item) = ev.get("item") {
                                let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                match kind {
                                    "reasoning" => emit_cli_event(
                                        &app,
                                        AgentCliStreamEvent {
                                            turn_id: turn_id.clone(),
                                            kind: "activity".to_string(),
                                            activity_kind: Some("thinking".to_string()),
                                            title: Some("正在思考".to_string()),
                                            detail: item
                                                .get("text")
                                                .and_then(|v| v.as_str())
                                                .map(str::to_string),
                                            text: None,
                                        },
                                    ),
                                    "mcp_tool_call" => emit_cli_event(
                                        &app,
                                        AgentCliStreamEvent {
                                            turn_id: turn_id.clone(),
                                            kind: "activity".to_string(),
                                            activity_kind: Some("tool".to_string()),
                                            title: Some(format!(
                                                "调用工具 {}",
                                                item.get("tool")
                                                    .and_then(|v| v.as_str())
                                                    .unwrap_or("dogsc")
                                            )),
                                            detail: None,
                                            text: None,
                                        },
                                    ),
                                    "command_execution" => emit_cli_event(
                                        &app,
                                        AgentCliStreamEvent {
                                            turn_id: turn_id.clone(),
                                            kind: "activity".to_string(),
                                            activity_kind: Some("tool".to_string()),
                                            title: Some("正在运行命令".to_string()),
                                            detail: item
                                                .get("command")
                                                .and_then(|v| v.as_str())
                                                .map(str::to_string),
                                            text: None,
                                        },
                                    ),
                                    _ => {}
                                }
                            }
                        } else if ev_type == "item.completed" {
                            if let Some(item) = ev.get("item") {
                                if item.get("type").and_then(|v| v.as_str())
                                    == Some("agent_message")
                                {
                                    if let Some(txt) = item.get("text").and_then(|v| v.as_str()) {
                                        let clean = txt.trim();
                                        if !clean.is_empty() {
                                            last_assistant_text = clean.to_string();
                                            emit_cli_event(
                                                &app,
                                                AgentCliStreamEvent {
                                                    turn_id: turn_id.clone(),
                                                    kind: "message".to_string(),
                                                    activity_kind: None,
                                                    title: None,
                                                    detail: None,
                                                    text: Some(clean.to_string()),
                                                },
                                            );
                                        }
                                    }
                                }
                            }
                        } else if ev_type == "error" || ev_type == "turn.failed" {
                            result_is_error = true;
                            let msg = ev
                                .get("message")
                                .or_else(|| ev.pointer("/error/message"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("Codex 执行失败");
                            final_result_text = Some(msg.to_string());
                        }
                    }
                    _ => {
                        // Antigravity CLI stream-json
                        if let Some(txt) = ev
                            .get("text")
                            .or_else(|| ev.pointer("/message/text"))
                            .or_else(|| ev.get("result"))
                            .and_then(|v| v.as_str())
                        {
                            let clean = txt.trim();
                            if !clean.is_empty() {
                                last_assistant_text = clean.to_string();
                                emit_cli_event(
                                    &app,
                                    AgentCliStreamEvent {
                                        turn_id: turn_id.clone(),
                                        kind: "message".to_string(),
                                        activity_kind: None,
                                        title: None,
                                        detail: None,
                                        text: Some(clean.to_string()),
                                    },
                                );
                            }
                        }
                    }
                }
            }
        }

        if let Some(t) = err_thread {
            let _ = t.join();
        }

        let exit_ok = if let Ok(mut guard) = child_for_wait.lock() {
            if let Some(mut c) = guard.take() {
                c.wait().map(|s| s.success()).unwrap_or(false)
            } else {
                // Already killed via stop_agent_cli_turn
                false
            }
        } else {
            false
        };

        if let Some(reply_path) = codex_reply_file {
            if let Ok(txt) = fs::read_to_string(&reply_path) {
                let clean = txt.trim();
                if !clean.is_empty() {
                    final_result_text = Some(clean.to_string());
                }
            }
        }
        for f in temp_files_to_clean {
            let _ = fs::remove_file(f);
        }

        let err_log = stderr_buf
            .lock()
            .map(|s| s.trim().to_string())
            .unwrap_or_default();

        if exit_ok && !result_is_error {
            let reply_to_emit = match final_result_text {
                Some(ref r) if !r.trim().is_empty() && r.trim() != last_assistant_text => {
                    Some(r.trim().to_string())
                }
                _ => None,
            };
            emit_cli_event(
                &app,
                AgentCliStreamEvent {
                    turn_id,
                    kind: "done".to_string(),
                    activity_kind: None,
                    title: None,
                    detail: None,
                    text: reply_to_emit,
                },
            );
        } else {
            let msg = final_result_text
                .filter(|s| !s.trim().is_empty())
                .or_else(|| if !err_log.is_empty() { Some(err_log) } else { None })
                .unwrap_or_else(|| "CLI 进程已停止或未完成本次请求。".to_string());
            emit_cli_event(
                &app,
                AgentCliStreamEvent {
                    turn_id,
                    kind: "error".to_string(),
                    activity_kind: None,
                    title: None,
                    detail: None,
                    text: Some(msg),
                },
            );
        }
    });

    Ok(ActiveCliHandle {
        turn_id: req.turn_id,
        child: child_arc,
    })
}
