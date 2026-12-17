#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // 1:1 mirror of upstream `dogsc-mcp`: when spawned with `--mcp-stdio` by Claude Code,
    // Codex, or Antigravity CLI, run the pure stdio MCP bridge and exit without opening a GUI.
    if std::env::args().any(|a| a == "--mcp-stdio") {
        dogsc_windows_lib::run_mcp_stdio();
        return;
    }
    dogsc_windows_lib::run();
}
