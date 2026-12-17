use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    mpsc, Arc, Mutex,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

pub const MCP_BIND_ADDR: &str = "127.0.0.1:41739";
pub const MCP_BIND_PORT: u16 = 41739;

static REQ_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolCallEvent {
    pub request_id: String,
    pub tool: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatus {
    pub running: bool,
    pub endpoint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BridgeInfo {
    port: u16,
    token: String,
}

pub type PendingToolMap = Arc<Mutex<HashMap<String, mpsc::Sender<Result<Value, String>>>>>;

pub struct McpServerHandle {
    stop_flag: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
    pub pending_calls: PendingToolMap,
    pub token: String,
}

pub fn bridge_info_path() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let dir = PathBuf::from(local).join("DogSC");
        let _ = fs::create_dir_all(&dir);
        return dir.join("agent-bridge.json");
    }
    std::env::temp_dir().join("dogsc-agent-bridge.json")
}

fn generate_bridge_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    format!("dogsc-{:x}-{:x}", pid, nanos)
}

pub fn dogsc_skill_instructions() -> &'static str {
    concat!(
        "You are editing a screen recording in DogSC Windows 11 via the `dogsc` MCP server.\n",
        "Core workflow (mirroring upstream DogSC-Skill.md):\n",
        "1. Always inspect first (`project_summary`, `timeline_get`, `pointer_events`, `subtitles_get`, `audio_analyze_edits`) before modifying clips so you use exact IDs and output seconds.\n",
        "2. Call `app_help` with topic `口播剪辑`, `字幕`, or `动效包装` when you need detailed rules.\n",
        "3. Coordinates: all clip times are output timeline seconds; `zoom_add` and `highlight_add` use normalized `0-1` (top-left origin); `html_create` uses `0-100` canvas percent (keep cards at `y <= 82` so they do not cover bottom subtitles).\n",
        "4. Every write tool supports Ctrl+Z undo in the live editor. Reply concisely in the user's language summarizing exact edits and timestamps."
    )
}

pub fn mcp_tool_catalog() -> Value {
    json!([
        {
            "name": "app_help",
            "description": "Read DogSC specialist guides for speech cutting (口播剪辑), subtitles/translation (字幕), or motion packaging (动效包装).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "topic": { "type": "string", "description": "Optional topic: 口播剪辑 | 字幕 | 动效包装" }
                }
            }
        },
        {
            "name": "project_summary",
            "description": "Read overall project metadata: duration, playhead, clip counts, appearance settings, and pointer event count.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "timeline_get",
            "description": "Inspect all timeline tracks (segments, zoomClips, screen3DClips, masks, htmlMotions, markers) with exact IDs and output seconds.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "from": { "type": "number" },
                    "to": { "type": "number" }
                }
            }
        },
        {
            "name": "pointer_events",
            "description": "Inspect recorded mouse click/move/keystroke events mapped onto output timeline seconds (normalized 0-1 coordinates).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "from": { "type": "number" },
                    "to": { "type": "number" },
                    "clicksOnly": { "type": "boolean" }
                }
            }
        },
        {
            "name": "audio_analyze_edits",
            "description": "Analyze audio silences, repeated phrases, and verbal fillers across the video and subtitles.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "noiseDb": { "type": "number", "default": -35 },
                    "minPause": { "type": "number", "default": 0.45 }
                }
            }
        },
        {
            "name": "timeline_cut",
            "description": "Ripple-cut one or more output-time ranges [{start, end}] out of the main video track.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ranges": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "start": { "type": "number" },
                                "end": { "type": "number" }
                            },
                            "required": ["start", "end"]
                        }
                    }
                },
                "required": ["ranges"]
            }
        },
        {
            "name": "timeline_split",
            "description": "Split the main video segment at a specific output time in seconds.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "time": { "type": "number" }
                }
            }
        },
        {
            "name": "timeline_remove",
            "description": "Delete one or more clips (segments, zooms, 3D motions, masks, HTML motions, or subtitles) by their IDs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ids": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["ids"]
            }
        },
        {
            "name": "timeline_update",
            "description": "Update properties of an existing clip by ID (startTime, endTime, scale, targetX, targetY, playbackRate, tiltX, tiltY, titleText, primaryText, secondaryText, etc.).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "patch": { "type": "object" }
                },
                "required": ["id", "patch"]
            }
        },
        {
            "name": "zoom_add",
            "description": "Add a zoom clip at output-time [start, end] focusing on normalized (x, y) in 0-1 with scale (1.2-3.0).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "start": { "type": "number" },
                    "end": { "type": "number" },
                    "scale": { "type": "number", "default": 1.6 },
                    "x": { "type": "number", "default": 0.5 },
                    "y": { "type": "number", "default": 0.5 },
                    "easing": { "type": "string", "enum": ["spring", "cubic", "smooth", "quintic", "linear"] },
                    "followCursor": { "type": "boolean" }
                },
                "required": ["start", "end"]
            }
        },
        {
            "name": "zoom_auto_plan",
            "description": "Re-plan automatic spring zoom clips from recorded pointer events using upstream DogSC clustering & deadzone follow physics.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "scale": { "type": "number", "default": 1.6 }
                }
            }
        },
        {
            "name": "motion3d_add",
            "description": "Add a 3D perspective camera motion clip over [start, end] with tiltX/tiltY degrees and perspective.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "start": { "type": "number" },
                    "end": { "type": "number" },
                    "tiltX": { "type": "number", "default": 5 },
                    "tiltY": { "type": "number", "default": -11 },
                    "perspective": { "type": "number", "default": 1150 },
                    "dynamicFollow": { "type": "boolean", "default": true }
                },
                "required": ["start", "end"]
            }
        },
        {
            "name": "highlight_add",
            "description": "Add a spotlight highlight or privacy blur mask over [start, end] with normalized 0-1 rect (x, y, width, height).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "start": { "type": "number" },
                    "end": { "type": "number" },
                    "mode": { "type": "string", "enum": ["spotlight", "blur"], "default": "spotlight" },
                    "x": { "type": "number", "default": 0.3 },
                    "y": { "type": "number", "default": 0.3 },
                    "width": { "type": "number", "default": 0.35 },
                    "height": { "type": "number", "default": 0.25 },
                    "strength": { "type": "number", "default": 14 }
                },
                "required": ["start", "end"]
            }
        },
        {
            "name": "html_create",
            "description": "Add a native HTML motion overlay card (step-badge, callout-pill, lower-third, key-shortcut) at canvas percent x/y (0-100, keep y<=82).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "start": { "type": "number" },
                    "end": { "type": "number" },
                    "templateId": { "type": "string", "enum": ["step-badge", "callout-pill", "lower-third", "key-shortcut"] },
                    "titleText": { "type": "string" },
                    "subtitleText": { "type": "string" },
                    "badgeText": { "type": "string" },
                    "x": { "type": "number", "default": 22 },
                    "y": { "type": "number", "default": 18 },
                    "scale": { "type": "number", "default": 100 },
                    "accentColor": { "type": "string" },
                    "bgColor": { "type": "string" },
                    "textColor": { "type": "string" }
                },
                "required": ["start", "end", "titleText"]
            }
        },
        {
            "name": "subtitles_get",
            "description": "Read all current subtitle cues with IDs, timestamps, primaryText, and secondaryText.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "subtitles_update_text",
            "description": "Update primaryText and/or secondaryText of specific subtitle cues by ID.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cues": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "primaryText": { "type": "string" },
                                "secondaryText": { "type": "string" }
                            },
                            "required": ["id"]
                        }
                    }
                },
                "required": ["cues"]
            }
        },
        {
            "name": "subtitles_set",
            "description": "Replace the entire subtitle track with a new list of cues [{start, end, primaryText, secondaryText}].",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cues": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "start": { "type": "number" },
                                "end": { "type": "number" },
                                "primaryText": { "type": "string" },
                                "secondaryText": { "type": "string" }
                            },
                            "required": ["start", "end", "primaryText"]
                        }
                    }
                },
                "required": ["cues"]
            }
        },
        {
            "name": "subtitles_align_split",
            "description": "Auto-split overly long subtitle cues into shorter balanced lines.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "maxCharsPerCue": { "type": "number", "default": 22 }
                }
            }
        },
        {
            "name": "settings_get",
            "description": "Read current whole-video canvas appearance and performance preset settings.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "settings_set",
            "description": "Update whole-video appearance settings via a partial JSON patch matching settings_get fields.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "patch": { "type": "object" }
                },
                "required": ["patch"]
            }
        },
        {
            "name": "set_performance_preset",
            "description": "Switch Windows performance preset (eco / balanced / max).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "preset": { "type": "string", "enum": ["eco", "balanced", "max"] }
                },
                "required": ["preset"]
            }
        }
    ])
}

impl McpServerHandle {
    pub fn start(app: AppHandle) -> Result<Self, String> {
        let listener = TcpListener::bind(MCP_BIND_ADDR)
            .map_err(|e| format!("无法绑定本地 MCP 端口 {}: {}", MCP_BIND_ADDR, e))?;
        listener
            .set_nonblocking(true)
            .map_err(|e| format!("设置非阻塞监听失败: {}", e))?;

        let token = generate_bridge_token();
        let info = BridgeInfo {
            port: MCP_BIND_PORT,
            token: token.clone(),
        };
        if let Ok(json_str) = serde_json::to_string_pretty(&info) {
            let _ = fs::write(bridge_info_path(), json_str);
        }

        let stop_flag = Arc::new(AtomicBool::new(false));
        let flag_clone = Arc::clone(&stop_flag);
        let pending_calls: PendingToolMap = Arc::new(Mutex::new(HashMap::new()));
        let pending_clone = Arc::clone(&pending_calls);
        let token_clone = token.clone();

        let handle = thread::spawn(move || {
            while !flag_clone.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, _addr)) => {
                        let app_c = app.clone();
                        let pending_c = Arc::clone(&pending_clone);
                        let token_c = token_clone.clone();
                        // Handle each client on its own thread so concurrent MCP calls never block each other
                        thread::spawn(move || {
                            handle_http_client(stream, &app_c, &pending_c, &token_c);
                        });
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(35));
                    }
                    Err(_) => {
                        thread::sleep(Duration::from_millis(100));
                    }
                }
            }
        });

        Ok(Self {
            stop_flag,
            handle: Some(handle),
            pending_calls,
            token,
        })
    }

    pub fn resolve_pending(
        &self,
        request_id: &str,
        result: Option<Value>,
        error: Option<String>,
    ) -> bool {
        let sender = self
            .pending_calls
            .lock()
            .ok()
            .and_then(|mut map| map.remove(request_id));
        if let Some(tx) = sender {
            let payload = match error {
                Some(e) if !e.is_empty() => Err(e),
                _ => Ok(result.unwrap_or(json!({ "ok": true }))),
            };
            let _ = tx.send(payload);
            true
        } else {
            false
        }
    }

    pub fn stop(mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        let _ = fs::remove_file(bridge_info_path());
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn read_http_request(stream: &mut TcpStream) -> Option<(String, HashMap<String, String>, String)> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut raw = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut header_end = None;

    while header_end.is_none() {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        raw.extend_from_slice(&chunk[..n]);
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = Some(pos + 4);
        }
        if raw.len() > 256 * 1024 {
            return None;
        }
    }

    let hdr_end = header_end?;
    let header_str = String::from_utf8_lossy(&raw[..hdr_end - 4]).to_string();
    let mut lines = header_str.lines();
    let request_line = lines.next()?.to_string();
    let path = request_line
        .split_whitespace()
        .nth(1)
        .unwrap_or("/")
        .to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_length = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);

    let mut body_bytes = raw[hdr_end..].to_vec();
    while body_bytes.len() < content_length {
        let to_read = (content_length - body_bytes.len()).min(16384);
        let mut tmp = vec![0u8; to_read];
        let n = stream.read(&mut tmp).ok()?;
        if n == 0 {
            break;
        }
        body_bytes.extend_from_slice(&tmp[..n]);
    }

    let body = String::from_utf8_lossy(&body_bytes[..body_bytes.len().min(content_length.max(body_bytes.len()))])
        .trim()
        .to_string();
    Some((path, headers, body))
}

fn invoke_frontend_tool(
    app: &AppHandle,
    pending_calls: &PendingToolMap,
    tool: String,
    arguments: Value,
) -> Result<Value, String> {
    let editor = app
        .get_webview_window("editor")
        .ok_or_else(|| "DogSC 编辑器窗口未就绪，请先打开编辑器窗口。".to_string())?;

    let req_num = REQ_COUNTER.fetch_add(1, Ordering::Relaxed);
    let request_id = format!("mcp-req-{}", req_num);
    let (tx, rx) = mpsc::channel::<Result<Value, String>>();

    {
        let mut guard = pending_calls
            .lock()
            .map_err(|_| "MCP 队列锁异常".to_string())?;
        guard.insert(request_id.clone(), tx);
    }

    if let Err(e) = editor.emit(
        "dogsc-mcp-tool-call",
        McpToolCallEvent {
            request_id: request_id.clone(),
            tool,
            arguments,
        },
    ) {
        if let Ok(mut guard) = pending_calls.lock() {
            guard.remove(&request_id);
        }
        return Err(format!("无法派发工具调用到编辑器前端: {}", e));
    }

    match rx.recv_timeout(Duration::from_secs(600)) {
        Ok(res) => res,
        Err(_) => {
            if let Ok(mut guard) = pending_calls.lock() {
                guard.remove(&request_id);
            }
            Err("工具调用等待编辑器响应超时 (600s)".to_string())
        }
    }
}

fn handle_http_client(
    mut stream: TcpStream,
    app: &AppHandle,
    pending_calls: &PendingToolMap,
    expected_token: &str,
) {
    let Some((path, headers, body)) = read_http_request(&mut stream) else {
        return;
    };

    let response_json = if path == "/rpc" {
        let auth = headers.get("authorization").map(|s| s.as_str()).unwrap_or("");
        let expected_auth = format!("Bearer {}", expected_token);
        if auth != expected_auth {
            json!({ "error": "Unauthorized bridge token" })
        } else {
            match serde_json::from_str::<Value>(&body) {
                Ok(req) => {
                    let method = req
                        .get("method")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let params = req.get("params").cloned().unwrap_or(json!({}));
                    match invoke_frontend_tool(app, pending_calls, method, params) {
                        Ok(res) => json!({ "result": res }),
                        Err(err) => json!({ "error": err }),
                    }
                }
                Err(e) => json!({ "error": format!("Invalid RPC JSON: {}", e) }),
            }
        }
    } else if body.is_empty() {
        json!({
            "name": "dogsc-windows-mcp",
            "version": "3.4.0",
            "status": "ready",
            "endpoint": format!("http://{}/mcp", MCP_BIND_ADDR)
        })
    } else {
        match serde_json::from_str::<Value>(&body) {
            Ok(rpc) => dispatch_json_rpc(rpc, app, pending_calls),
            Err(e) => json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": { "code": -32700, "message": format!("Invalid JSON: {}", e) }
            }),
        }
    };

    let body_str = response_json.to_string();
    let http_resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body_str.len(),
        body_str
    );
    let _ = stream.write_all(http_resp.as_bytes());
    let _ = stream.flush();
}

fn dispatch_json_rpc(rpc: Value, app: &AppHandle, pending_calls: &PendingToolMap) -> Value {
    let id = rpc.get("id").cloned().unwrap_or(Value::Null);
    let method = rpc.get("method").and_then(|m| m.as_str()).unwrap_or("");

    match method {
        "initialize" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": rpc.pointer("/params/protocolVersion").and_then(|v| v.as_str()).unwrap_or("2024-11-05"),
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "dogsc", "version": "3.4.0" },
                "instructions": dogsc_skill_instructions()
            }
        }),
        "ping" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {}
        }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "tools": mcp_tool_catalog() }
        }),
        "tools/call" => {
            let params = rpc.get("params").cloned().unwrap_or(json!({}));
            let tool = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let arguments = params.get("arguments").cloned().unwrap_or(json!({}));

            match invoke_frontend_tool(app, pending_calls, tool, arguments) {
                Ok(res) => {
                    let text = serde_json::to_string_pretty(&res).unwrap_or_else(|_| res.to_string());
                    json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": text }],
                            "isError": false
                        }
                    })
                }
                Err(err) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{ "type": "text", "text": err }],
                        "isError": true
                    }
                }),
            }
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": format!("Method not found: {}", method) }
        }),
    }
}

/// Pure stdio MCP server mode (`dogsc-windows.exe --mcp-stdio`), 1:1 port of upstream `Sources/DogSCMCP/main.swift`.
/// Launched directly by Claude Code, Codex, or Antigravity CLI; forwards `tools/call` to the running GUI app's `/rpc`.
pub fn run_stdio_mcp_bridge() {
    let stdin = std::io::stdin();
    let stdout = Arc::new(Mutex::new(std::io::stdout()));

    let write_msg = |out: &Arc<Mutex<std::io::Stdout>>, obj: Value| {
        if let Ok(mut guard) = out.lock() {
            let _ = writeln!(guard, "{}", obj);
            let _ = guard.flush();
        }
    };

    for line in BufReader::new(stdin.lock()).lines() {
        let Ok(line) = line else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let Some(method) = msg.get("method").and_then(|v| v.as_str()) else {
            continue;
        };
        let params = msg.get("params").cloned().unwrap_or(json!({}));
        let Some(id) = msg.get("id").cloned() else {
            // JSON-RPC notifications require no reply
            continue;
        };

        match method {
            "initialize" => {
                let pv = params
                    .get("protocolVersion")
                    .and_then(|v| v.as_str())
                    .unwrap_or("2024-11-05");
                write_msg(
                    &stdout,
                    json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "protocolVersion": pv,
                            "capabilities": { "tools": {} },
                            "serverInfo": { "name": "dogsc", "version": "3.4.0" },
                            "instructions": dogsc_skill_instructions()
                        }
                    }),
                );
            }
            "ping" => {
                write_msg(&stdout, json!({ "jsonrpc": "2.0", "id": id, "result": {} }));
            }
            "tools/list" => {
                write_msg(
                    &stdout,
                    json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "tools": mcp_tool_catalog() }
                    }),
                );
            }
            "tools/call" => {
                let name = params
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let args = params.get("arguments").cloned().unwrap_or(json!({}));
                let out_c = Arc::clone(&stdout);
                thread::spawn(move || {
                    let (text, is_error) = forward_stdio_rpc_to_gui(&name, args);
                    if let Ok(mut guard) = out_c.lock() {
                        let _ = writeln!(
                            guard,
                            "{}",
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "content": [{ "type": "text", "text": text }],
                                    "isError": is_error
                                }
                            })
                        );
                        let _ = guard.flush();
                    }
                });
            }
            _ => {
                write_msg(
                    &stdout,
                    json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": { "code": -32601, "message": format!("Method not found: {}", method) }
                    }),
                );
            }
        }
    }
}

fn forward_stdio_rpc_to_gui(method: &str, params: Value) -> (String, bool) {
    let not_open = "DogSC 编辑器当前未运行或本地桥接未开启，请先打开 DogSC Windows 编辑器。(DogSC bridge is not running.)";
    let Ok(info_bytes) = fs::read_to_string(bridge_info_path()) else {
        return (not_open.to_string(), true);
    };
    let Ok(info) = serde_json::from_str::<BridgeInfo>(&info_bytes) else {
        return (not_open.to_string(), true);
    };

    let addr = format!("127.0.0.1:{}", info.port);
    let Ok(mut stream) = TcpStream::connect(&addr) else {
        return (not_open.to_string(), true);
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(620)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let payload = json!({ "method": method, "params": params }).to_string();
    let http_req = format!(
        "POST /rpc HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        addr,
        info.token,
        payload.len(),
        payload
    );
    if stream.write_all(http_req.as_bytes()).is_err() || stream.flush().is_err() {
        return ("发送请求到 DogSC 本地桥接失败。".to_string(), true);
    }

    let mut resp_bytes = Vec::new();
    if stream.read_to_end(&mut resp_bytes).is_err() {
        return ("读取 DogSC 本地桥接响应失败。".to_string(), true);
    }
    let resp_str = String::from_utf8_lossy(&resp_bytes);
    let body = resp_str.split("\r\n\r\n").nth(1).unwrap_or("").trim();
    match serde_json::from_str::<Value>(body) {
        Ok(v) => {
            if let Some(err) = v.get("error").and_then(|e| e.as_str()) {
                (err.to_string(), true)
            } else if let Some(res) = v.get("result") {
                (
                    serde_json::to_string_pretty(res).unwrap_or_else(|_| res.to_string()),
                    false,
                )
            } else {
                ("ok".to_string(), false)
            }
        }
        Err(_) => (format!("无效的桥接响应: {}", body), true),
    }
}
