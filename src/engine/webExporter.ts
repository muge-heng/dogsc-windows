import { isTauriEnvironment, runNativeFfmpegExport } from '../bridge/nativeBridge';
import { getTotalOutputDuration } from '../core/timelineMap';
import type { ExportRequest, PerformanceConfig, ProjectState } from '../core/types';
import { getAspectDimensions, renderCompositeFrame } from './compositor';

export async function exportProject(
  project: ProjectState,
  request: ExportRequest,
  perf: PerformanceConfig,
  videoElement: HTMLVideoElement | null,
  onProgress: (percent: number, message: string) => void
): Promise<{ filename: string; downloadUrl?: string; nativePath?: string }> {
  // Prefer native Rust + FFmpeg hardware pipeline when running inside Tauri on Windows 11
  if (isTauriEnvironment() && project.sourceVideoPath) {
    const res = await runNativeFfmpegExport(
      project.sourceVideoPath,
      project.segments,
      request,
      perf,
      onProgress
    );
    return {
      filename: res.outputPath.split(/[\\/]/).pop() || `${project.name}.${request.format}`,
      nativePath: res.outputPath,
    };
  }

  // Browser / Demo mode: real Canvas MediaRecorder offline-paced export
  const heightMap = { '1080p': 720, '1440p': 1080, '4k': 1440 } as const;
  const dims = getAspectDimensions(project.appearance.aspectRatio, heightMap[request.resolution]);
  const canvas = document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法初始化导出画布上下文');

  const totalDuration = Math.max(0.5, getTotalOutputDuration(project.segments));
  const stream = canvas.captureStream(request.fps);
  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : 'video/webm';

  const bitrateMap = { compact: 4_000_000, balanced: 8_000_000, high: 14_000_000 } as const;
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: bitrateMap[request.quality],
  });

  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const finished = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
  });

  recorder.start();
  onProgress(5, '正在逐帧合成画面与运镜...');

  const stepSec = 1 / Math.min(request.fps, 30);
  for (let t = 0; t <= totalDuration; t += stepSec) {
    renderCompositeFrame(ctx, dims.width, dims.height, project, {
      outputTime: t,
      allowAnimatedBg: true,
      blurRadiusFactor: 1,
      videoElement,
    });
    const pct = Math.min(96, Math.round((t / totalDuration) * 90 + 5));
    onProgress(pct, `正在渲染成片 (${t.toFixed(1)}s / ${totalDuration.toFixed(1)}s)`);
    await new Promise((r) => setTimeout(r, 12));
  }

  recorder.stop();
  const blob = await finished;
  const downloadUrl = URL.createObjectURL(blob);
  const safeName = `${project.name.replace(/[\\/:*?"<>|]/g, '_')}_${request.resolution}.webm`;
  onProgress(100, '导出完成');
  return { filename: safeName, downloadUrl };
}
