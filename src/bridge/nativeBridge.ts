import type {
  PerformanceConfig,
  PointerEventRecord,
  RecordingMarker,
  RecordingSegment,
  SystemResourceStats,
} from '../core/types';

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export interface CaptureSourceItem {
  id: string;
  name: string;
  kind: 'display' | 'window' | 'area';
  x: number;
  y: number;
  width: number;
  height: number;
  monitorIndex?: number;
}

export interface AudioDeviceInfo {
  id: string;
  name: string;
  kind: 'mic' | 'system';
}

export interface SelectedAreaPayload {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NativeRecordingOptions {
  source: CaptureSourceItem;
  fps: number;
  encoder: string;
  recordSystemAudio: boolean;
  recordMic: boolean;
  micDeviceName: string | null;
}

export interface FinishedRecordingPayload {
  name: string;
  videoPath: string;
  webcamPath?: string | null;
  duration: number;
  hasAudio: boolean;
  pointerEvents: PointerEventRecord[];
  markers?: RecordingMarker[];
}

export interface RecentRecordingItem {
  name: string;
  videoPath: string;
  webcamPath?: string | null;
  sizeMb: number;
  createdTs: number;
}

export interface FramePipeExportConfig {
  projectName: string;
  width: number;
  height: number;
  fps: number;
  codec: string;
  quality: string;
  encoder: string;
  threads: number;
  priority: string;
  sourceAudioPath: string | null;
  segments: { sourceStart: number; sourceDuration: number; playbackRate: number }[];
  audioVolume?: number;
}

export interface McpServerStatus {
  running: boolean;
  endpoint: string;
}

export async function convertLocalVideoSrc(videoPath: string): Promise<string> {
  if (isTauriEnvironment()) {
    const { convertFileSrc } = await import('@tauri-apps/api/core');
    return convertFileSrc(videoPath);
  }
  return videoPath;
}

export async function listCaptureSources(): Promise<CaptureSourceItem[]> {
  if (isTauriEnvironment()) {
    try {
      return await tauriInvoke<CaptureSourceItem[]>('list_capture_sources');
    } catch {
      // fallback
    }
  }
  return [
    {
      id: 'display-1',
      name: '主显示器 (1920x1080)',
      kind: 'display',
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      monitorIndex: 1,
    },
  ];
}

export async function listAudioDevices(): Promise<AudioDeviceInfo[]> {
  if (!isTauriEnvironment()) return [];
  try {
    return await tauriInvoke<AudioDeviceInfo[]>('list_audio_devices');
  } catch {
    return [];
  }
}

export async function openAreaPicker(): Promise<void> {
  if (isTauriEnvironment()) {
    await tauriInvoke('open_area_picker');
  }
}

export async function confirmAreaSelection(area: SelectedAreaPayload): Promise<void> {
  if (isTauriEnvironment()) {
    await tauriInvoke('confirm_area_selection', { area });
  }
}

export async function cancelAreaSelection(): Promise<void> {
  if (isTauriEnvironment()) {
    await tauriInvoke('cancel_area_selection');
  }
}

export async function toggleMemoWindow(): Promise<boolean> {
  if (!isTauriEnvironment()) return false;
  try {
    return await tauriInvoke<boolean>('toggle_memo_window');
  } catch {
    return false;
  }
}

export async function startNativeRecording(options: NativeRecordingOptions): Promise<boolean> {
  return tauriInvoke<boolean>('start_native_recording', { options });
}

export async function stopNativeRecording(): Promise<FinishedRecordingPayload> {
  return tauriInvoke<FinishedRecordingPayload>('stop_native_recording');
}

export async function saveSidecarWebcam(
  videoPath: string,
  base64Webm: string
): Promise<string> {
  return tauriInvoke<string>('save_sidecar_webcam', { videoPath, base64Webm });
}

export async function extractAudioForAsr(videoPath: string): Promise<string> {
  return tauriInvoke<string>('extract_audio_for_asr', { videoPath });
}

export async function listRecentRecordings(): Promise<RecentRecordingItem[]> {
  if (!isTauriEnvironment()) return [];
  try {
    return await tauriInvoke<RecentRecordingItem[]>('list_recent_recordings');
  } catch {
    return [];
  }
}

export async function loadRecordingPointerEvents(
  videoPath: string
): Promise<PointerEventRecord[]> {
  if (!isTauriEnvironment()) return [];
  try {
    return await tauriInvoke<PointerEventRecord[]>('load_recording_pointer_events', {
      videoPath,
    });
  } catch {
    return [];
  }
}

export async function loadRecordingMarkers(videoPath: string): Promise<RecordingMarker[]> {
  if (!isTauriEnvironment()) return [];
  try {
    return await tauriInvoke<RecordingMarker[]>('load_recording_markers', {
      videoPath,
    });
  } catch {
    return [];
  }
}

export async function saveProjectFile(
  videoPath: string,
  projectJson: string
): Promise<string | null> {
  if (!isTauriEnvironment()) return null;
  try {
    return await tauriInvoke<string>('save_project_file', {
      videoPath,
      projectJson,
    });
  } catch {
    return null;
  }
}

export async function loadProjectFile(videoPath: string): Promise<string | null> {
  if (!isTauriEnvironment()) return null;
  try {
    return await tauriInvoke<string | null>('load_project_file', {
      videoPath,
    });
  } catch {
    return null;
  }
}

export async function openEditorWindow(payload?: FinishedRecordingPayload): Promise<void> {
  if (isTauriEnvironment()) {
    await tauriInvoke('open_editor_window', { payload: payload ?? null });
  }
}

export async function showRecorderIsland(): Promise<void> {
  if (isTauriEnvironment()) {
    await tauriInvoke('show_recorder_island');
  }
}

export async function setWindowExcludeFromCapture(exclude: boolean): Promise<boolean> {
  if (isTauriEnvironment()) {
    try {
      return await tauriInvoke<boolean>('set_exclude_from_capture', { exclude });
    } catch {
      return false;
    }
  }
  return false;
}

export async function minimizeCurrentWindow(): Promise<void> {
  if (!isTauriEnvironment()) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().minimize();
}

export async function toggleMaximizeCurrentWindow(): Promise<void> {
  if (!isTauriEnvironment()) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().toggleMaximize();
}

export async function closeCurrentWindow(): Promise<void> {
  if (!isTauriEnvironment()) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().close();
}

export async function hideCurrentWindow(): Promise<void> {
  if (!isTauriEnvironment()) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().hide();
}

let cachedWindowModule: typeof import('@tauri-apps/api/window') | null = null;
if (typeof window !== 'undefined' && isTauriEnvironment()) {
  void import('@tauri-apps/api/window')
    .then((m) => {
      cachedWindowModule = m;
    })
    .catch(() => {});
}

export async function startDraggingCurrentWindow(): Promise<void> {
  if (!isTauriEnvironment()) return;
  try {
    const mod = cachedWindowModule ?? (await import('@tauri-apps/api/window'));
    cachedWindowModule = mod;
    await mod.getCurrentWindow().startDragging();
  } catch {
    try {
      await tauriInvoke('start_window_drag');
    } catch {
      // ignore drag failure
    }
  }
}

export async function applyNativePerformancePolicy(config: PerformanceConfig): Promise<void> {
  if (isTauriEnvironment()) {
    try {
      await tauriInvoke('apply_performance_policy', {
        priority: config.exportPriority,
        maxThreads: config.exportThreads,
        captureFps: config.captureFps,
      });
    } catch {
      // Ignore outside native host
    }
  }
}

export async function pollSystemResources(
  previewFps: number,
  droppedFrames: number,
  isIdleThrottled: boolean,
  encoderPref: string
): Promise<SystemResourceStats> {
  if (isTauriEnvironment()) {
    try {
      const nativeStats = await tauriInvoke<{
        cpu_usage_percent: number;
        memory_used_mb: number;
        memory_total_mb: number;
        detected_encoder: string;
      }>('get_system_resources');
      return {
        cpuUsagePercent: Number(nativeStats.cpu_usage_percent.toFixed(1)),
        memoryUsedMb: Math.round(nativeStats.memory_used_mb),
        memoryTotalMb: Math.round(nativeStats.memory_total_mb),
        previewFps,
        droppedFrames,
        activeEncoder:
          encoderPref === 'auto' ? nativeStats.detected_encoder : encoderPref.toUpperCase(),
        isIdleThrottled,
        isNativeTauri: true,
      };
    } catch {
      // Fallback below
    }
  }

  return {
    cpuUsagePercent: isIdleThrottled ? 0.6 : Math.min(24, Math.round(previewFps * 0.25 + 2)),
    memoryUsedMb: 96,
    memoryTotalMb: 16384,
    previewFps,
    droppedFrames,
    activeEncoder: encoderPref === 'auto' ? 'WGC + FFmpeg' : encoderPref.toUpperCase(),
    isIdleThrottled,
    isNativeTauri: false,
  };
}

export async function beginFramePipeExport(config: FramePipeExportConfig): Promise<boolean> {
  return tauriInvoke<boolean>('begin_frame_pipe_export', { config });
}

export async function pushExportFrame(rgbaBytes: Uint8ClampedArray): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke(
    'push_export_frame',
    new Uint8Array(rgbaBytes.buffer, rgbaBytes.byteOffset, rgbaBytes.byteLength)
  );
}

export async function finishFramePipeExport(): Promise<string> {
  return tauriInvoke<string>('finish_frame_pipe_export');
}

export async function exportAudioM4a(
  sourcePath: string,
  segments: RecordingSegment[],
  perf: PerformanceConfig
): Promise<string> {
  return tauriInvoke<string>('export_audio_m4a', {
    sourcePath,
    segments: segments.map((s) => ({
      sourceStart: s.sourceStart,
      sourceDuration: s.sourceDuration,
      playbackRate: s.playbackRate,
    })),
    threads: perf.exportThreads,
    priority: perf.exportPriority,
  });
}

export async function startMcpServer(): Promise<McpServerStatus> {
  return tauriInvoke<McpServerStatus>('start_mcp_server');
}

export async function stopMcpServer(): Promise<McpServerStatus> {
  return tauriInvoke<McpServerStatus>('stop_mcp_server');
}

export async function getMcpStatus(): Promise<McpServerStatus> {
  if (!isTauriEnvironment()) {
    return { running: false, endpoint: 'http://127.0.0.1:41739/mcp' };
  }
  try {
    return await tauriInvoke<McpServerStatus>('get_mcp_status');
  } catch {
    return { running: false, endpoint: 'http://127.0.0.1:41739/mcp' };
  }
}

export interface AudioSilenceRange {
  start: number;
  end: number;
  duration: number;
}

export async function extractAudioWaveform(
  videoPath: string,
  buckets = 120
): Promise<number[]> {
  if (!isTauriEnvironment()) return [];
  try {
    return await tauriInvoke<number[]>('extract_audio_waveform', {
      videoPath,
      buckets,
    });
  } catch {
    return [];
  }
}

export async function detectAudioSilences(
  videoPath: string,
  noiseDb = -32,
  minDuration = 0.65
): Promise<AudioSilenceRange[]> {
  if (!isTauriEnvironment()) return [];
  try {
    return await tauriInvoke<AudioSilenceRange[]>('detect_audio_silences', {
      videoPath,
      noiseDb,
      minDuration,
    });
  } catch {
    return [];
  }
}

export interface AgentCliInfo {
  provider: 'claude' | 'codex' | 'agy';
  displayName: string;
  executableName: string;
  installed: boolean;
  path?: string | null;
  version?: string | null;
}

export interface AgentCliRunRequest {
  turnId: string;
  provider: 'claude' | 'codex' | 'agy';
  model?: string | null;
  effort?: string | null;
  request: string;
  projectSnapshot: string;
  history: { role: 'user' | 'assistant'; content: string }[];
}

export interface AgentCliStreamEvent {
  turnId: string;
  kind: 'activity' | 'message' | 'done' | 'error';
  activityKind?: 'thinking' | 'tool' | 'writing' | null;
  title?: string | null;
  detail?: string | null;
  text?: string | null;
}

export interface McpToolCallPayload {
  requestId: string;
  tool: string;
  arguments: Record<string, unknown>;
}

export async function respondMcpToolCall(
  requestId: string,
  result: unknown,
  error: string | null = null
): Promise<boolean> {
  if (!isTauriEnvironment()) return false;
  try {
    return await tauriInvoke<boolean>('respond_mcp_tool_call', {
      requestId,
      result: error ? null : result,
      error,
    });
  } catch {
    return false;
  }
}

export async function detectAgentClis(): Promise<AgentCliInfo[]> {
  if (!isTauriEnvironment()) {
    return [
      { provider: 'claude', displayName: 'Claude Code', executableName: 'claude', installed: false },
      { provider: 'codex', displayName: 'Codex', executableName: 'codex', installed: false },
      { provider: 'agy', displayName: 'Antigravity CLI', executableName: 'agy', installed: false },
    ];
  }
  try {
    return await tauriInvoke<AgentCliInfo[]>('detect_agent_clis');
  } catch {
    return [];
  }
}

export async function runAgentCliTurn(request: AgentCliRunRequest): Promise<boolean> {
  return tauriInvoke<boolean>('run_agent_cli_turn', { request });
}

export async function stopAgentCliTurn(): Promise<boolean> {
  if (!isTauriEnvironment()) return false;
  try {
    return await tauriInvoke<boolean>('stop_agent_cli_turn');
  } catch {
    return false;
  }
}
