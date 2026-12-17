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
  kind: 'display' | 'window' | 'area';
  width: number;
  height: number;
}

export interface NativeRecordingResult {
  videoUrl: string;
  videoPath: string | null;
  duration: number;
  pointerEvents: PointerEventRecord[];
}

export async function listCaptureSources(): Promise<CaptureSourceItem[]> {
  if (isTauriEnvironment()) {
    try {
      return await tauriInvoke<CaptureSourceItem[]>('list_capture_sources');
    } catch {
      // Fall through to default Windows display descriptor
    }
  }
  return [
    { id: 'display-primary', name: '主显示器 (1920 x 1080)', kind: 'display', width: 1920, height: 1080 },
    { id: 'window-active', name: '选择单个应用窗口', kind: 'window', width: 1440, height: 900 },
    { id: 'area-custom', name: '自定义框选区域', kind: 'area', width: 1280, height: 720 },
  ];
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

export async function applyNativePerformancePolicy(config: PerformanceConfig): Promise<void> {
  if (isTauriEnvironment()) {
    try {
      await tauriInvoke('apply_performance_policy', {
        priority: config.exportPriority,
        maxThreads: config.exportThreads,
        captureFps: config.captureFps,
      });
    } catch {
      // Ignore outside Windows native host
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
        activeEncoder: encoderPref === 'auto' ? nativeStats.detected_encoder : encoderPref.toUpperCase(),
        isIdleThrottled,
        isNativeTauri: true,
      };
    } catch {
      // Fallback below
    }
  }

  // WebView / Browser lightweight estimate
  const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  const usedMb = perfMem ? Math.round(perfMem.usedJSHeapSize / (1024 * 1024)) : 128;
  const totalMb = perfMem ? Math.round(perfMem.jsHeapSizeLimit / (1024 * 1024)) : 16384;
  return {
    cpuUsagePercent: isIdleThrottled ? 1.2 : Math.min(28, Math.round(previewFps * 0.28 + 3)),
    memoryUsedMb: usedMb,
    memoryTotalMb: totalMb,
    previewFps,
    droppedFrames,
    activeEncoder: encoderPref === 'auto' ? 'WebCodecs / FFmpeg' : encoderPref.toUpperCase(),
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
