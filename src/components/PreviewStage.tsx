import React, { useEffect, useRef, useState } from 'react';
import { computeEffectiveRenderParams } from '../core/performance';
import { getTotalOutputDuration, mapOutputTimeToSource } from '../core/timelineMap';
import type { AspectRatioPreset, SystemResourceStats } from '../core/types';
import { getAspectDimensions, renderCompositeFrame } from '../engine/compositor';
import type { EditorStore } from '../store/editorStore';
import { IconPause, IconPlay } from './Icons';

interface PreviewStageProps {
  store: EditorStore;
  videoRef: React.RefObject<HTMLVideoElement>;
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

export const PreviewStage: React.FC<PreviewStageProps> = ({
  store,
  videoRef,
  resourceStats,
  onFpsSample,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastActivityRef = useRef<number>(performance.now());
  const [windowVisible, setWindowVisible] = useState(true);

  const totalDuration = Math.max(0.1, getTotalOutputDuration(store.project.segments));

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
  }, [store.project, store.currentTime, store.performanceConfig, store.isPlaying]);

  // Playback clock + Performance-aware render loop
  useEffect(() => {
    let rafId = 0;
    let lastFrameMs = performance.now();
    let fpsFrames = 0;
    let fpsClock = performance.now();

    const drawSingleFrame = (outTime: number, renderScale: number, allowBg: boolean, blurFactor: number) => {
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

      // Sync source HTMLVideoElement if imported media is loaded
      const vid = videoRef.current;
      if (vid && !store.project.isDemoMode && store.project.sourceVideoUrl) {
        const hit = mapOutputTimeToSource(store.project.segments, outTime);
        if (hit && Math.abs(vid.currentTime - hit.sourceTime) > 0.08) {
          vid.currentTime = hit.sourceTime;
        }
      }

      renderCompositeFrame(ctx, dims.width, dims.height, store.project, {
        outputTime: outTime,
        allowAnimatedBg: allowBg,
        blurRadiusFactor: blurFactor,
        videoElement: vid,
      });
    };

    // Draw initial crisp frame immediately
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
    store.project,
    store.currentTime,
    store.isPlaying,
    store.performanceConfig,
    windowVisible,
    totalDuration,
  ]);

  const activeHtmlMotions = store.project.htmlMotions.filter(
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
          className="stage-frame-box"
          style={{
            aspectRatio: frameAspectStyle[store.project.appearance.aspectRatio],
            height: store.project.appearance.aspectRatio === '9:16' ? '100%' : 'auto',
            width: store.project.appearance.aspectRatio === '9:16' ? 'auto' : '100%',
            maxWidth: store.project.appearance.aspectRatio === '16:9' ? '920px' : '560px',
          }}
        >
          <canvas ref={canvasRef} className="stage-canvas" />

          {/* Native HTML Motion Overlay Layer (directly editable on canvas) */}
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
            <span>{resourceStats.isIdleThrottled ? '空闲降频 0 FPS' : `${resourceStats.previewFps} FPS`}</span>
            <span>CPU {resourceStats.cpuUsagePercent}%</span>
            <span>内存 {resourceStats.memoryUsedMb} MB</span>
            <span>{resourceStats.activeEncoder}</span>
          </div>
        )}
      </div>

      {/* Hidden media element for imported local video playback */}
      {store.project.sourceVideoUrl && (
        <video
          ref={videoRef}
          src={store.project.sourceVideoUrl}
          muted
          playsInline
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
                  store.updatePerformance({ previewQuality: 'smooth', previewScale: 0.75, previewMaxFps: 30 })
                }
              >
                流畅
              </button>
              <button
                className={store.performanceConfig.previewQuality === 'native' ? 'active' : ''}
                onClick={() =>
                  store.updatePerformance({ previewQuality: 'native', previewScale: 1.0, previewMaxFps: 60 })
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
