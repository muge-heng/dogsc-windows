import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  convertLocalVideoSrc,
  isTauriEnvironment,
  listRecentRecordings,
  loadProjectFile,
  loadRecordingMarkers,
  loadRecordingPointerEvents,
  showRecorderIsland,
  type RecentRecordingItem,
} from '../bridge/nativeBridge';
import { computeEffectiveRenderParams } from '../core/performance';
import { getTotalOutputDuration, mapOutputTimeToSource } from '../core/timelineMap';
import type { AspectRatioPreset, SystemResourceStats } from '../core/types';
import { getAspectDimensions, renderCompositeFrame } from '../engine/compositor';
import type { EditorStore } from '../store/editorStore';
import { IconFolder, IconPause, IconPlay, IconRecord } from './Icons';

interface PreviewStageProps {
  store: EditorStore;
  videoRef: React.RefObject<HTMLVideoElement>;
  cameraVideoRef?: React.RefObject<HTMLVideoElement>;
  wallpaperVideoRef?: React.RefObject<HTMLVideoElement>;
  wallpaperImageRef?: React.RefObject<HTMLImageElement>;
  resourceStats: SystemResourceStats;
  onFpsSample: (fps: number, throttled: boolean) => void;
}

function formatTimecode(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const centi = Math.floor((safe - Math.floor(safe)) * 100);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(mins)}:${p(secs)}.${p(centi)}`;
}

function formatCreatedTime(unixSec: number): string {
  if (!unixSec) return '';
  const d = new Date(unixSec * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

type StageDragState =
  | {
      kind: 'motion';
      id: string;
      startClientX: number;
      startClientY: number;
      origX: number;
      origY: number;
      stageW: number;
      stageH: number;
    }
  | {
      kind: 'mask-move' | 'mask-resize';
      id: string;
      startClientX: number;
      startClientY: number;
      origX: number;
      origY: number;
      origW: number;
      origH: number;
      stageW: number;
      stageH: number;
    };

export const PreviewStage: React.FC<PreviewStageProps> = ({
  store,
  videoRef,
  cameraVideoRef,
  wallpaperVideoRef,
  wallpaperImageRef,
  resourceStats,
  onFpsSample,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageBoxRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastActivityRef = useRef<number>(performance.now());
  const stageDragRef = useRef<StageDragState | null>(null);

  const [windowVisible, setWindowVisible] = useState(true);
  const [videoReadyTick, setVideoReadyTick] = useState(0);
  const [recentList, setRecentList] = useState<RecentRecordingItem[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(false);

  const hasMedia = store.project.segments.length > 0;
  const totalDuration = Math.max(0.1, getTotalOutputDuration(store.project.segments));

  const refreshRecentRecordings = useCallback(async () => {
    setLoadingRecent(true);
    try {
      const items = await listRecentRecordings();
      setRecentList(items);
    } finally {
      setLoadingRecent(false);
    }
  }, []);

  useEffect(() => {
    if (!hasMedia) {
      void refreshRecentRecordings();
    }
  }, [hasMedia, refreshRecentRecordings]);

  const handleOpenRecent = async (item: RecentRecordingItem) => {
    const [srcUrl, camUrl, pointerEvents, markers, savedJson] = await Promise.all([
      convertLocalVideoSrc(item.videoPath),
      item.webcamPath ? convertLocalVideoSrc(item.webcamPath) : Promise.resolve(null),
      loadRecordingPointerEvents(item.videoPath),
      loadRecordingMarkers(item.videoPath),
      loadProjectFile(item.videoPath),
    ]);
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.src = srcUrl;
    probe.onloadedmetadata = () => {
      const dur = Number.isFinite(probe.duration) && probe.duration > 0 ? probe.duration : 10;
      store.loadImportedMedia(
        item.name,
        srcUrl,
        dur,
        pointerEvents,
        item.videoPath,
        camUrl,
        item.webcamPath ?? null,
        markers,
        savedJson
      );
    };
    probe.onerror = () => {
      store.loadImportedMedia(
        item.name,
        srcUrl,
        10,
        pointerEvents,
        item.videoPath,
        camUrl,
        item.webcamPath ?? null,
        markers,
        savedJson
      );
    };
  };

  const handleImportLocalFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.src = url;
    probe.onloadedmetadata = () => {
      const dur = Number.isFinite(probe.duration) && probe.duration > 0 ? probe.duration : 10;
      store.loadImportedMedia(file.name.replace(/\.[^.]+$/, ''), url, dur, [], null);
    };
    probe.onerror = () => {
      store.loadImportedMedia(file.name.replace(/\.[^.]+$/, ''), url, 10, [], null);
    };
    e.target.value = '';
  };

  // Real preview audio playback synced with store.isPlaying and appearance.audioVolume
  useEffect(() => {
    const vid = videoRef.current;
    const camVid = cameraVideoRef?.current ?? null;
    if (!vid || store.project.isDemoMode) return;

    const volRatio = Math.max(0, Math.min(1, store.project.appearance.audioVolume / 100));
    vid.volume = volRatio;
    vid.muted = !store.isPlaying || volRatio <= 0.001;

    const hit = mapOutputTimeToSource(store.project.segments, store.currentTime);
    const rate = hit && !hit.segment.isFreezeFrame ? hit.segment.playbackRate : 1;
    vid.playbackRate = Math.max(0.25, Math.min(4, rate));

    if (store.isPlaying && hit && !hit.segment.isFreezeFrame) {
      if (vid.paused) {
        vid.play().catch(() => {
          // If WebView autoplay policy blocks unmuted playback, fall back muted
          vid.muted = true;
          vid.play().catch(() => {});
        });
      }
      if (camVid && store.project.sourceWebcamUrl && camVid.paused) {
        camVid.playbackRate = vid.playbackRate;
        camVid.play().catch(() => {});
      }
    } else {
      if (!vid.paused) vid.pause();
      if (camVid && !camVid.paused) camVid.pause();
    }
  }, [
    store.isPlaying,
    store.project.appearance.audioVolume,
    store.project.isDemoMode,
    store.project.sourceWebcamUrl,
    store.project.segments,
    videoRef,
    cameraVideoRef,
  ]);

  // Direct stage pointer drag for HTML Motions and Blur/Spotlight Masks
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const drag = stageDragRef.current;
      if (!drag) return;
      const dx = e.clientX - drag.startClientX;
      const dy = e.clientY - drag.startClientY;

      if (drag.kind === 'motion') {
        const nx = Math.max(4, Math.min(96, drag.origX + (dx / drag.stageW) * 100));
        const ny = Math.max(4, Math.min(96, drag.origY + (dy / drag.stageH) * 100));
        store.updateHtmlMotion(drag.id, {
          x: Number(nx.toFixed(1)),
          y: Number(ny.toFixed(1)),
        });
      } else if (drag.kind === 'mask-move') {
        const nx = Math.max(0, Math.min(1 - drag.origW, drag.origX + dx / drag.stageW));
        const ny = Math.max(0, Math.min(1 - drag.origH, drag.origY + dy / drag.stageH));
        store.updateMask(drag.id, {
          x: Number(nx.toFixed(3)),
          y: Number(ny.toFixed(3)),
        });
      } else if (drag.kind === 'mask-resize') {
        const nw = Math.max(0.06, Math.min(1 - drag.origX, drag.origW + dx / drag.stageW));
        const nh = Math.max(0.06, Math.min(1 - drag.origY, drag.origH + dy / drag.stageH));
        store.updateMask(drag.id, {
          width: Number(nw.toFixed(3)),
          height: Number(nh.toFixed(3)),
        });
      }
    };

    const onUp = () => {
      stageDragRef.current = null;
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [store]);

  // Track window visibility for smart idle GPU throttling
  useEffect(() => {
    const onVis = () => {
      setWindowVisible(!document.hidden);
      lastActivityRef.current = performance.now();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Wake compositor whenever project, playhead, or settings change
  useEffect(() => {
    lastActivityRef.current = performance.now();
  }, [store.project, store.currentTime, store.performanceConfig, store.isPlaying, videoReadyTick]);

  // Playback clock + Performance-aware render loop (only when project has media)
  useEffect(() => {
    if (!hasMedia) {
      onFpsSample(0, true);
      return;
    }

    let rafId = 0;
    let lastFrameMs = performance.now();
    let fpsFrames = 0;
    let fpsClock = performance.now();

    const drawSingleFrame = (
      outTime: number,
      renderScale: number,
      allowBg: boolean,
      blurFactor: number
    ) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const baseH = Math.round(720 * renderScale);
      const dims = getAspectDimensions(store.project.appearance.aspectRatio, baseH);
      if (canvas.width !== dims.width || canvas.height !== dims.height) {
        canvas.width = dims.width;
        canvas.height = dims.height;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Sync source HTMLVideoElement & real webcam HTMLVideoElement
      const vid = videoRef.current;
      const camVid = cameraVideoRef?.current ?? null;
      const wpVid = wallpaperVideoRef?.current ?? null;
      const wpImg = wallpaperImageRef?.current ?? null;
      if (
        store.project.appearance.backgroundKind === 'video-wallpaper' &&
        wpVid &&
        Number.isFinite(wpVid.duration) &&
        wpVid.duration > 0.1
      ) {
        const targetWp = outTime % wpVid.duration;
        if (Math.abs(wpVid.currentTime - targetWp) > 0.12) {
          wpVid.currentTime = targetWp;
        }
      }
      const hit = mapOutputTimeToSource(store.project.segments, outTime);
      if (hit && !store.project.isDemoMode) {
        const driftThreshold = store.isPlaying ? 0.22 : 0.04;
        if (
          vid &&
          store.project.sourceVideoUrl &&
          !vid.seeking &&
          Math.abs(vid.currentTime - hit.sourceTime) > driftThreshold
        ) {
          vid.currentTime = hit.sourceTime;
        }
        if (
          camVid &&
          store.project.sourceWebcamUrl &&
          !camVid.seeking &&
          Math.abs(camVid.currentTime - hit.sourceTime) > driftThreshold
        ) {
          camVid.currentTime = hit.sourceTime;
        }
      }

      renderCompositeFrame(ctx, dims.width, dims.height, store.project, {
        outputTime: outTime,
        allowAnimatedBg: allowBg,
        blurRadiusFactor: blurFactor,
        videoElement: vid,
        cameraVideoElement: camVid,
        wallpaperVideoElement: wpVid,
        wallpaperImageElement: wpImg,
      });
    };

    const initParams = computeEffectiveRenderParams(
      store.performanceConfig,
      store.isPlaying,
      windowVisible,
      0
    );
    drawSingleFrame(
      store.currentTime,
      initParams.renderScale,
      initParams.allowAnimatedBg,
      initParams.blurRadiusFactor
    );

    const tick = (now: number) => {
      const idleMs = now - lastActivityRef.current;
      const eff = computeEffectiveRenderParams(
        store.performanceConfig,
        store.isPlaying,
        windowVisible,
        idleMs
      );

      if (eff.shouldRender && eff.targetFps > 0) {
        const minInterval = 1000 / eff.targetFps;
        const deltaMs = now - lastFrameMs;
        if (deltaMs >= minInterval * 0.92) {
          lastFrameMs = now;
          fpsFrames += 1;

          let t = store.currentTime;
          if (store.isPlaying) {
            t += Math.min(deltaMs / 1000, 0.1);
            if (t >= totalDuration) {
              t = 0;
              store.setIsPlaying(false);
            }
            store.setCurrentTime(t);
          }

          drawSingleFrame(t, eff.renderScale, eff.allowAnimatedBg, eff.blurRadiusFactor);
        }
      }

      if (now - fpsClock >= 900) {
        const measured = Math.round((fpsFrames * 1000) / Math.max(1, now - fpsClock));
        onFpsSample(eff.isIdleThrottled ? 0 : measured, eff.isIdleThrottled);
        fpsFrames = 0;
        fpsClock = now;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    hasMedia,
    store.project,
    store.currentTime,
    store.isPlaying,
    store.performanceConfig,
    windowVisible,
    totalDuration,
    videoReadyTick,
  ]);

  const handleStageClickForZoomFocus = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!e.altKey) return;
    const box = stageBoxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const fx = Number(Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width)).toFixed(3));
    const fy = Number(Math.max(0.05, Math.min(0.95, (e.clientY - rect.top) / rect.height)).toFixed(3));

    const targetZoom =
      (store.selection.kind === 'zoom' &&
        store.project.zoomClips.find((z) => z.id === store.selection.id)) ||
      store.project.zoomClips.find(
        (z) => store.currentTime >= z.startTime && store.currentTime <= z.endTime
      );

    if (targetZoom) {
      store.updateZoomClip(targetZoom.id, { focus: { x: fx, y: fy }, origin: 'manual' });
      store.flashNotice(`已更新缩放焦点 (${Math.round(fx * 100)}%, ${Math.round(fy * 100)}%)`);
    } else {
      store.flashNotice('当前时间点无缩放段，请先在时间轴选中或添加一个缩放段');
    }
  };

  if (!hasMedia) {
    return (
      <section className="center-stage">
        <div className="empty-workspace-hub">
          <div className="empty-hub-card">
            <div className="empty-hub-header">
              <img src="/app-icon.png" alt="DogSC" className="empty-hub-icon" />
              <div>
                <div className="empty-hub-title">DogSC 工作台</div>
                <div className="empty-hub-subtitle">
                  录制完成后自动带入时间轴、点击缩放轨迹与标记点，或继续上次未完工程
                </div>
              </div>
            </div>

            <div className="empty-hub-actions">
              <button
                className="rec-start-btn"
                onClick={() => {
                  if (isTauriEnvironment()) {
                    void showRecorderIsland();
                  } else {
                    store.flashNotice('桌面悬浮录制岛仅在 Windows 11 客户端中运行');
                  }
                }}
              >
                <IconRecord size={14} />
                <span>呼出桌面悬浮录制岛</span>
              </button>

              <button
                className="pill-btn"
                style={{ height: 32, padding: '0 14px' }}
                onClick={() => fileInputRef.current?.click()}
              >
                <IconFolder size={14} />
                <span>导入本地视频</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="video/mp4,video/webm,video/quicktime,video/*"
                style={{ display: 'none' }}
                onChange={handleImportLocalFile}
              />
            </div>

            <div className="recent-section">
              <div className="section-label">
                <span>最近录制 (Videos\DogSC)</span>
                <button className="icon-btn" onClick={() => void refreshRecentRecordings()}>
                  刷新
                </button>
              </div>
              {loadingRecent ? (
                <div className="recent-empty">正在扫描录制目录...</div>
              ) : recentList.length === 0 ? (
                <div className="recent-empty">
                  暂无录制文件。点击上方「呼出桌面悬浮录制岛」直接录制桌面或应用窗口。
                </div>
              ) : (
                <div className="recent-list">
                  {recentList.slice(0, 6).map((item) => (
                    <button
                      key={item.videoPath}
                      className="recent-row"
                      onClick={() => void handleOpenRecent(item)}
                    >
                      <span className="recent-name">{item.name}</span>
                      <span className="recent-meta tabular">
                        {item.sizeMb.toFixed(1)} MB · {formatCreatedTime(item.createdTs)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="empty-hub-footer">
              <button className="empty-hub-footer-link" onClick={store.loadDemoProject}>
                仅测试动效：手动载入内置示例工程
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  const activeHtmlMotions = store.project.htmlMotions.filter(
    (m) => store.currentTime >= m.startTime && store.currentTime <= m.endTime
  );
  const activeMasks = store.project.masks.filter(
    (m) => store.currentTime >= m.startTime && store.currentTime <= m.endTime
  );

  const aspectRatios: AspectRatioPreset[] = ['16:9', '9:16', '1:1', '4:3'];
  const frameAspectStyle: Record<AspectRatioPreset, string> = {
    '16:9': '16 / 9',
    '9:16': '9 / 16',
    '1:1': '1 / 1',
    '4:3': '4 / 3',
  };

  return (
    <section className="center-stage">
      <div className="stage-canvas-wrap">
        <div
          ref={stageBoxRef}
          className="stage-frame-box"
          onClick={handleStageClickForZoomFocus}
          title="提示：按住 Alt 点击画布可直接设定缩放聚焦点"
          style={{
            aspectRatio: frameAspectStyle[store.project.appearance.aspectRatio],
            height: store.project.appearance.aspectRatio === '9:16' ? '100%' : 'auto',
            width: store.project.appearance.aspectRatio === '9:16' ? 'auto' : '100%',
            maxWidth: '100%',
            maxHeight: '100%',
          }}
        >
          <canvas ref={canvasRef} className="stage-canvas" />

          {/* Direct-manipulation Blur/Spotlight Mask Handles */}
          {activeMasks.length > 0 && (
            <div className="html-motion-layer">
              {activeMasks.map((mask) => {
                const selected =
                  store.selection.kind === 'mask' && store.selection.id === mask.id;
                return (
                  <div
                    key={mask.id}
                    className={`stage-mask-box ${selected ? 'selected' : ''}`}
                    style={{
                      left: `${mask.x * 100}%`,
                      top: `${mask.y * 100}%`,
                      width: `${mask.width * 100}%`,
                      height: `${mask.height * 100}%`,
                    }}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      const rect = stageBoxRef.current?.getBoundingClientRect();
                      if (!rect) return;
                      store.setSelection({ kind: 'mask', id: mask.id });
                      stageDragRef.current = {
                        kind: 'mask-move',
                        id: mask.id,
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        origX: mask.x,
                        origY: mask.y,
                        origW: mask.width,
                        origH: mask.height,
                        stageW: rect.width,
                        stageH: rect.height,
                      };
                    }}
                  >
                    <span className="stage-mask-tag">
                      {mask.mode === 'blur' ? '柔化' : '聚光'}
                    </span>
                    <div
                      className="stage-mask-resize"
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        const rect = stageBoxRef.current?.getBoundingClientRect();
                        if (!rect) return;
                        store.setSelection({ kind: 'mask', id: mask.id });
                        stageDragRef.current = {
                          kind: 'mask-resize',
                          id: mask.id,
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          origX: mask.x,
                          origY: mask.y,
                          origW: mask.width,
                          origH: mask.height,
                          stageW: rect.width,
                          stageH: rect.height,
                        };
                      }}
                    />
                  </div>
                );
              })}
            </div>
          )}

          {/* Native HTML Motion Overlay Layer (directly draggable & editable on canvas) */}
          <div className="html-motion-layer">
            {activeHtmlMotions.map((motion) => {
              const selected =
                store.selection.kind === 'motion' && store.selection.id === motion.id;
              return (
                <div
                  key={motion.id}
                  className={`html-motion-node ${selected ? 'selected' : ''}`}
                  style={{
                    left: `${motion.x}%`,
                    top: `${motion.y}%`,
                    transform: `translate(-50%, -50%) scale(${motion.scale / 100}) rotate(${motion.rotation}deg)`,
                    opacity: motion.opacity / 100,
                    backgroundColor: motion.bgColor,
                    color: motion.textColor,
                  }}
                  onMouseDown={(e) => {
                    const target = e.target as HTMLElement;
                    if (target.isContentEditable) return;
                    e.stopPropagation();
                    const rect = stageBoxRef.current?.getBoundingClientRect();
                    if (!rect) return;
                    store.setSelection({ kind: 'motion', id: motion.id });
                    stageDragRef.current = {
                      kind: 'motion',
                      id: motion.id,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      origX: motion.x,
                      origY: motion.y,
                      stageW: rect.width,
                      stageH: rect.height,
                    };
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    store.setSelection({ kind: 'motion', id: motion.id });
                  }}
                >
                  {motion.badgeText && (
                    <span
                      className="html-motion-badge"
                      style={{
                        backgroundColor: motion.accentColor,
                        color: '#FFFFFF',
                      }}
                    >
                      {motion.badgeText}
                    </span>
                  )}
                  <div
                    className="html-motion-title"
                    contentEditable
                    suppressContentEditableWarning
                    onBlur={(e) =>
                      store.updateHtmlMotion(motion.id, {
                        titleText: e.currentTarget.textContent || motion.titleText,
                      })
                    }
                  >
                    {motion.titleText}
                  </div>
                  {motion.subtitleText && (
                    <div
                      className="html-motion-sub"
                      contentEditable
                      suppressContentEditableWarning
                      onBlur={(e) =>
                        store.updateHtmlMotion(motion.id, {
                          subtitleText: e.currentTarget.textContent || '',
                        })
                      }
                    >
                      {motion.subtitleText}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Optional Live Resource Monitor HUD */}
        {store.performanceConfig.showResourceOverlay && (
          <div className="resource-hud tabular">
            <span>
              {resourceStats.isIdleThrottled ? '空闲降频 0 FPS' : `${resourceStats.previewFps} FPS`}
            </span>
            <span>CPU {resourceStats.cpuUsagePercent}%</span>
            <span>内存 {resourceStats.memoryUsedMb} MB</span>
            <span>{resourceStats.activeEncoder}</span>
          </div>
        )}
      </div>

      {/* Hidden media elements for real recorded / imported local video & webcam playback */}
      {store.project.sourceVideoUrl && (
        <video
          ref={videoRef}
          src={store.project.sourceVideoUrl}
          playsInline
          preload="auto"
          onLoadedData={() => setVideoReadyTick((n) => n + 1)}
          onSeeked={() => setVideoReadyTick((n) => n + 1)}
          style={{ display: 'none' }}
        />
      )}
      {store.project.sourceWebcamUrl && cameraVideoRef && (
        <video
          ref={cameraVideoRef}
          src={store.project.sourceWebcamUrl}
          muted
          playsInline
          preload="auto"
          onLoadedData={() => setVideoReadyTick((n) => n + 1)}
          onSeeked={() => setVideoReadyTick((n) => n + 1)}
          style={{ display: 'none' }}
        />
      )}

      {store.project.appearance.backgroundKind === 'video-wallpaper' &&
        store.project.appearance.wallpaperUrl &&
        wallpaperVideoRef && (
          <video
            ref={wallpaperVideoRef}
            src={store.project.appearance.wallpaperUrl}
            muted
            loop
            playsInline
            preload="auto"
            onLoadedData={() => setVideoReadyTick((n) => n + 1)}
            onSeeked={() => setVideoReadyTick((n) => n + 1)}
            style={{ display: 'none' }}
          />
        )}
      {store.project.appearance.backgroundKind === 'image-wallpaper' &&
        store.project.appearance.wallpaperUrl &&
        wallpaperImageRef && (
          <img
            ref={wallpaperImageRef}
            src={store.project.appearance.wallpaperUrl}
            alt=""
            onLoad={() => setVideoReadyTick((n) => n + 1)}
            style={{ display: 'none' }}
          />
        )}

      {/* Playback & Stage Quick Controls */}
      <div className="playback-bar">
        <div
          className="scrub-bar"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
            store.setCurrentTime(ratio * totalDuration);
          }}
        >
          <div
            className="scrub-fill"
            style={{ width: `${Math.min(100, (store.currentTime / totalDuration) * 100)}%` }}
          />
        </div>

        <div className="playback-controls-row">
          <div className="playback-group">
            <select
              className="chip-btn"
              value={store.project.appearance.aspectRatio}
              onChange={(e) =>
                store.updateAppearance({ aspectRatio: e.target.value as AspectRatioPreset })
              }
              aria-label="画布比例"
            >
              {aspectRatios.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <button className="icon-btn" onClick={() => store.addMask('blur')}>
              柔化区域
            </button>
            <button className="icon-btn" onClick={() => store.addHtmlMotion('step-badge')}>
              + 添加动效
            </button>
          </div>

          <div className="playback-group">
            <button
              className="icon-btn"
              onClick={() => store.setCurrentTime(Math.max(0, store.currentTime - 2))}
              title="后退 2 秒"
            >
              -2s
            </button>
            <button
              className="play-circle-btn"
              onClick={() => store.setIsPlaying((p) => !p)}
              title="播放 / 暂停 (Space)"
            >
              {store.isPlaying ? <IconPause size={15} /> : <IconPlay size={15} />}
            </button>
            <button
              className="icon-btn"
              onClick={() => store.setCurrentTime(Math.min(totalDuration, store.currentTime + 2))}
              title="前进 2 秒"
            >
              +2s
            </button>
          </div>

          <div className="playback-group">
            <span className="control-value tabular">
              {formatTimecode(store.currentTime)}
              <span style={{ color: 'var(--text-tertiary)', marginLeft: 4 }}>
                / {formatTimecode(totalDuration)}
              </span>
            </span>
            <div className="quality-segmented" title="切换流畅代理与原画预览">
              <button
                className={store.performanceConfig.previewQuality === 'smooth' ? 'active' : ''}
                onClick={() =>
                  store.updatePerformance({
                    previewQuality: 'smooth',
                    previewScale: 0.75,
                    previewMaxFps: 30,
                  })
                }
              >
                流畅
              </button>
              <button
                className={store.performanceConfig.previewQuality === 'native' ? 'active' : ''}
                onClick={() =>
                  store.updatePerformance({
                    previewQuality: 'native',
                    previewScale: 1.0,
                    previewMaxFps: 60,
                  })
                }
              >
                原画
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
