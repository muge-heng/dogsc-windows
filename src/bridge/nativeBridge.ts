import type {
  ExportRequest,
  PerformanceConfig,
  PointerEventRecord,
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
  kind: 'display' | 'window';
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FinishedRecordingPayload {
  name: string;
  videoPath: string;
  duration: number;
  pointerEvents: PointerEventRecord[];
}

export interface RecentRecordingItem {
  name: string;
  videoPath: string;
  sizeMb: number;
  createdTs: number;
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
    },
  ];
}

export async function startNativeRecording(
  source: CaptureSourceItem,
  fps: number,
  encoder: string
): Promise<boolean> {
  return tauriInvoke<boolean>('start_native_recording', { source, fps, encoder });
}

export async function stopNativeRecording(): Promise<FinishedRecordingPayload> {
  return tauriInvoke<FinishedRecordingPayload>('stop_native_recording');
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

export async function startDraggingCurrentWindow(): Promise<void> {
  if (!isTauriEnvironment()) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().startDragging();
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

  const perfMem = (
    performance as unknown as {
      memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number };
    }
  ).memory;
  const usedMb = perfMem ? Math.round(perfMem.usedJSHeapSize / (1024 * 1024)) : 96;
  const totalMb = perfMem ? Math.round(perfMem.jsHeapSizeLimit / (1024 * 1024)) : 16384;
  return {
    cpuUsagePercent: isIdleThrottled ? 0.8 : Math.min(24, Math.round(previewFps * 0.25 + 2)),
    memoryUsedMb: usedMb,
    memoryTotalMb: totalMb,
    previewFps,
    droppedFrames,
    activeEncoder: encoderPref === 'auto' ? 'Native FFmpeg' : encoderPref.toUpperCase(),
    isIdleThrottled,
    isNativeTauri: false,
  };
}

export async function runNativeFfmpegExport(
  sourcePath: string,
  segments: RecordingSegment[],
  request: ExportRequest,
  perf: PerformanceConfig,
  onProgress: (pct: number, status: string) => void
): Promise<{ outputPath: string }> {
  if (!isTauriEnvironment()) {
    throw new Error('NOT_TAURI');
  }
  onProgress(10, '正在启动 Windows 硬件编码管线...');
  const outputPath = await tauriInvoke<string>('export_project_ffmpeg', {
    sourcePath,
    segments,
    format: request.format,
    codec: request.codec,
    resolution: request.resolution,
    fps: request.fps,
    quality: request.quality,
    encoder: request.encoder,
    threads: perf.exportThreads,
    priority: perf.exportPriority,
  });
  onProgress(100, '导出完成');
  return { outputPath };
}
