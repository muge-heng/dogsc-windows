use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const MCP_BIND_ADDR: &str = "127.0.0.1:41739";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolCallEvent {
    pub tool: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatus {
    pub running: bool,
    pub endpoint: String,
}

pub struct McpServerHandle {
    stop_flag: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl McpServerHandle {
    pub fn start(app: AppHandle) -> Result<Self, String> {
        let listener = TcpListener::bind(MCP_BIND_ADDR)
            .map_err(|e| format!("无法绑定本地 MCP 端口 {}: {}", MCP_BIND_ADDR, e))?;
        listener
            .set_nonblocking(true)
            .map_err(|e| format!("设置非阻塞监听失败: {}", e))?;

        let stop_flag = Arc::new(AtomicBool::new(false));
        let flag_clone = Arc::clone(&stop_flag);

        let handle = thread::spawn(move || {
            while !flag_clone.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, _addr)) => {
                        handle_http_client(stream, &app);
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(60));
                    }
                    Err(_) => {
                        thread::sleep(Duration::from_millis(120));
                    }
                }
            }
        });

        Ok(Self {
            stop_flag,
            handle: Some(handle),
        })
    }

    pub fn stop(mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn handle_http_client(mut stream: TcpStream, app: &AppHandle) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut buf = vec![0u8; 32768];
    let n = match stream.read(&mut buf) {
        Ok(n) if n > 0 => n,
        _ => return,
    };
    let req = String::from_utf8_lossy(&buf[..n]);

    // Extract JSON body after HTTP header separator
    let body = req
        .split("\r\n\r\n")
        .nth(1)
        .unwrap_or("")
        .trim();

    let response_json = if body.is_empty() {
        json!({
            "name": "dogsc-windows-mcp",
            "version": "3.0.0",
            "status": "ready",
            "endpoint": format!("http://{}/mcp", MCP_BIND_ADDR)
        })
    } else {
        match serde_json::from_str::<Value>(body) {
            Ok(rpc) => dispatch_json_rpc(rpc, app),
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

fn dispatch_json_rpc(rpc: Value, app: &AppHandle) -> Value {
    let id = rpc.get("id").cloned().unwrap_or(Value::Null);
    let method = rpc.get("method").and_then(|m| m.as_str()).unwrap_or("");

    match method {
        "initialize" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "dogsc-windows", "version": "3.0.0" }
            }
        }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "tools": [
                    {
                        "name": "split_at_playhead",
                        "description": "Split the active main video segment at the current playhead time.",
                        "inputSchema": { "type": "object", "properties": {} }
                    },
                    {
                        "name": "regenerate_auto_zoom",
                        "description": "Re-plan spring auto-zoom animations from recorded pointer click events.",
                        "inputSchema": {
                            "type": "object",
                            "properties": { "scale": { "type": "number", "default": 1.55 } }
                        }
                    },
                    {
                        "name": "add_screen_3d",
                        "description": "Insert a 3D dynamic perspective camera motion clip at the current playhead.",
                        "inputSchema": { "type": "object", "properties": {} }
                    },
                    {
                        "name": "add_html_motion",
                        "description": "Insert an editable native HTML motion overlay at the current playhead.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "templateId": {
                                    "type": "string",
                                    "enum": ["step-badge", "callout-pill", "lower-third", "key-shortcut"]
                                }
                            }
                        }
                    },
                    {
                        "name": "update_appearance",
                        "description": "Update DogSC canvas background, aspect ratio, padding, or corner radius.",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "aspectRatio": { "type": "string", "enum": ["16:9", "9:16", "1:1", "4:3"] },
                                "backgroundKind": { "type": "string" },
                                "padding": { "type": "number" },
                                "cornerRadius": { "type": "number" }
                            }
                        }
                    },
                    {
                        "name": "set_performance_preset",
                        "description": "Switch Windows performance preset (eco, balanced, max).",
                        "inputSchema": {
                            "type": "object",
                            "properties": {
                                "preset": { "type": "string", "enum": ["eco", "balanced", "max"] }
                            },
                            "required": ["preset"]
                        }
                    }
                ]
            }
        }),
        "tools/call" => {
            let params = rpc.get("params").cloned().unwrap_or(json!({}));
            let tool = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let arguments = params.get("arguments").cloned().unwrap_or(json!({}));

            if let Some(editor) = app.get_webview_window("editor") {
                let _ = editor.emit(
                    "mcp-tool-call",
                    McpToolCallEvent {
                        tool: tool.clone(),
                        arguments,
                    },
                );
                json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{ "type": "text", "text": format!("Executed tool '{}' in DogSC Editor.", tool) }]
                    }
                })
            } else {
                json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32000, "message": "DogSC Editor window is not available." }
                })
            }
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": format!("Method not found: {}", method) }
        }),
    }
}
