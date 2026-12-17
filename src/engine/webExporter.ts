import {
  beginFramePipeExport,
  exportAudioM4a,
  finishFramePipeExport,
  isTauriEnvironment,
  pushExportFrame,
} from '../bridge/nativeBridge';
import { clampAudioVolume } from '../core/projectPersistence';
import { getTotalOutputDuration, mapOutputTimeToSource } from '../core/timelineMap';
import type { ExportRequest, PerformanceConfig, ProjectState } from '../core/types';
import { getAspectDimensions, renderCompositeFrame } from './compositor';

async function seekVideoExact(video: HTMLVideoElement | null, targetTime: number): Promise<void> {
  if (!video || !video.src || video.readyState < 1) return;
  const clamped = Math.max(
    0,
    Math.min(targetTime, Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.02) : targetTime)
  );
  if (Math.abs(video.currentTime - clamped) < 0.008) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('seeked', done);
      resolve();
    };
    video.addEventListener('seeked', done, { once: true });
    video.currentTime = clamped;
    window.setTimeout(done, 180);
  });
}

export async function exportProject(
  project: ProjectState,
  request: ExportRequest,
  perf: PerformanceConfig,
  videoElement: HTMLVideoElement | null,
  onProgress: (percent: number, message: string) => void,
  cameraVideoElement: HTMLVideoElement | null = null,
  wallpaperVideoElement: HTMLVideoElement | null = null,
  wallpaperImageElement: HTMLImageElement | null = null
): Promise<{ filename: string; downloadUrl?: string; nativePath?: string }> {
  const totalDuration = Math.max(0.5, getTotalOutputDuration(project.segments));

  // Audio-only M4A native export
  if (request.format === 'm4a') {
    if (!isTauriEnvironment() || !project.sourceVideoPath) {
      throw new Error('纯音频 M4A 导出需要本地录制的源视频文件');
    }
    onProgress(15, '正在提取并按时间轴剪辑音轨...');
    const outPath = await exportAudioM4a(project.sourceVideoPath, project.segments, perf);
    onProgress(100, '音频导出完成');
    return {
      filename: outPath.split(/[\\/]/).pop() || `${project.name}.m4a`,
      nativePath: outPath,
    };
  }

  const heightMap = { '1080p': 1080, '1440p': 1440, '4k': 2160 } as const;
  const dims = getAspectDimensions(project.appearance.aspectRatio, heightMap[request.resolution]);
  const evenW = Math.floor(dims.width / 2) * 2;
  const evenH = Math.floor(dims.height / 2) * 2;

  const canvas = document.createElement('canvas');
  canvas.width = evenW;
  canvas.height = evenH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法初始化导出画布上下文');

  // TRUE WYSIWYG Native Windows 11 Frame-Pipe Hardware Export (Tauri + Bundled FFmpeg)
  if (isTauriEnvironment()) {
    onProgress(2, '正在初始化原生硬件编码管线 (RGBA Frame Pipe)...');
    await beginFramePipeExport({
      projectName: project.name,
      width: evenW,
      height: evenH,
      fps: request.fps,
      codec: request.codec,
      quality: request.quality,
      encoder: request.encoder,
      threads: perf.exportThreads,
      priority: perf.exportPriority,
      sourceAudioPath: project.sourceVideoPath,
      audioVolume: clampAudioVolume(project.appearance.audioVolume),
      segments: project.segments.map((s) => ({
        sourceStart: s.sourceStart,
        sourceDuration: s.sourceDuration,
        playbackRate: s.playbackRate,
      })),
    });

    const totalFrames = Math.max(1, Math.ceil(totalDuration * request.fps));
    for (let f = 0; f < totalFrames; f++) {
      const outTime = f / request.fps;
      const hit = mapOutputTimeToSource(project.segments, outTime);
      const wpSeek =
        project.appearance.backgroundKind === 'video-wallpaper' &&
        wallpaperVideoElement &&
        Number.isFinite(wallpaperVideoElement.duration) &&
        wallpaperVideoElement.duration > 0.1
          ? seekVideoExact(wallpaperVideoElement, outTime % wallpaperVideoElement.duration)
          : Promise.resolve();
      if (hit && !project.isDemoMode) {
        await Promise.all([
          seekVideoExact(videoElement, hit.sourceTime),
          seekVideoExact(cameraVideoElement, hit.sourceTime),
          wpSeek,
        ]);
      } else {
        await wpSeek;
      }

      renderCompositeFrame(ctx, evenW, evenH, project, {
        outputTime: outTime,
        allowAnimatedBg: true,
        blurRadiusFactor: 1,
        videoElement,
        cameraVideoElement,
        wallpaperVideoElement,
        wallpaperImageElement,
        includeHtmlMotionsOnCanvas: true,
      });

      const imgData = ctx.getImageData(0, 0, evenW, evenH);
      await pushExportFrame(imgData.data);

      if (f % 4 === 0 || f === totalFrames - 1) {
        const pct = Math.min(96, Math.round(((f + 1) / totalFrames) * 92 + 3));
        onProgress(pct, `正在逐帧硬件编码 (${f + 1} / ${totalFrames} 帧 · ${evenW}x${evenH})`);
      }
    }

    onProgress(98, '正在封装 MP4 与音轨...');
    const outputPath = await finishFramePipeExport();
    onProgress(100, '导出完成');
    return {
      filename: outputPath.split(/[\\/]/).pop() || `${project.name}.mp4`,
      nativePath: outputPath,
    };
  }

  // Fallback for browser preview testing
  const stream = canvas.captureStream(request.fps);
  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : 'video/webm';
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 8_000_000,
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const finished = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
  });
  recorder.start();

  const stepSec = 1 / Math.min(request.fps, 30);
  for (let t = 0; t <= totalDuration; t += stepSec) {
    renderCompositeFrame(ctx, evenW, evenH, project, {
      outputTime: t,
      allowAnimatedBg: true,
      blurRadiusFactor: 1,
      videoElement,
      cameraVideoElement,
      includeHtmlMotionsOnCanvas: true,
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
