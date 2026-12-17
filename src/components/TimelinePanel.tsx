import React, { useEffect, useRef, useState } from 'react';
import {
  detectAudioSilences,
  extractAudioWaveform,
  isTauriEnvironment,
} from '../bridge/nativeBridge';
import { removeSilencesFromSegments } from '../core/silenceCut';
import {
  getTotalOutputDuration,
  resolveTimelineSegments,
  snapTimeToTargets,
} from '../core/timelineMap';
import { nextUid, type EditorStore } from '../store/editorStore';
import {
  IconCursor,
  IconMagnet,
  IconScissors,
  IconSnowflake,
  IconTrash,
} from './Icons';

interface TimelinePanelProps {
  store: EditorStore;
}

type DragKind = 'zoom' | 'screen3d' | 'motion' | 'subtitle' | 'segment';
type DragMode = 'move' | 'resize-left' | 'resize-right';

interface ActiveDragState {
  kind: DragKind;
  id: string;
  mode: DragMode;
  startClientX: number;
  origStart: number;
  origEnd: number;
  moved: boolean;
}

export const TimelinePanel: React.FC<TimelinePanelProps> = ({ store }) => {
  const resolvedSegments = resolveTimelineSegments(store.project.segments);
  const totalDuration = Math.max(4, getTotalOutputDuration(store.project.segments));
  const pxPerSec = store.timelineZoom;
  const trackWidth = Math.max(900, Math.ceil((totalDuration + 2) * pxPerSec));

  const dragRef = useRef<ActiveDragState | null>(null);
  const lastSegmentDeltaRef = useRef<number>(0);
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>([]);
  const [filmstripFrames, setFilmstripFrames] = useState<string[]>([]);
  const [cuttingSilence, setCuttingSilence] = useState(false);

  // Extract real audio waveform peaks via bundled FFmpeg
  useEffect(() => {
    const videoPath = store.project.sourceVideoPath;
    if (!videoPath || !isTauriEnvironment()) {
      setWaveformPeaks([]);
      return;
    }
    let active = true;
    extractAudioWaveform(videoPath, 140).then((peaks) => {
      if (active) setWaveformPeaks(peaks);
    });
    return () => {
      active = false;
    };
  }, [store.project.sourceVideoPath]);

  // Extract real video filmstrip frames when showThumbnails is active
  useEffect(() => {
    const url = store.project.sourceVideoUrl;
    if (!url || !store.showThumbnails || store.project.isDemoMode) {
      setFilmstripFrames([]);
      return;
    }
    let cancelled = false;
    const vid = document.createElement('video');
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = 'auto';
    vid.src = url;

    const extract = async () => {
      await new Promise<void>((resolve) => {
        vid.onloadeddata = () => resolve();
        vid.onerror = () => resolve();
        window.setTimeout(resolve, 1500);
      });
      if (cancelled || !Number.isFinite(vid.duration) || vid.duration <= 0) return;

      const count = 12;
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = 96;
      thumbCanvas.height = 54;
      const tctx = thumbCanvas.getContext('2d');
      if (!tctx) return;

      const frames: string[] = [];
      for (let i = 0; i < count; i++) {
        if (cancelled) return;
        const target = (i / Math.max(1, count - 1)) * Math.max(0.1, vid.duration - 0.05);
        await new Promise<void>((resolve) => {
          vid.onseeked = () => resolve();
          vid.currentTime = target;
          window.setTimeout(resolve, 260);
        });
        if (vid.readyState >= 2) {
          tctx.drawImage(vid, 0, 0, thumbCanvas.width, thumbCanvas.height);
          frames.push(thumbCanvas.toDataURL('image/jpeg', 0.55));
        }
      }
      if (!cancelled) setFilmstripFrames(frames);
    };

    void extract();
    return () => {
      cancelled = true;
      vid.src = '';
    };
  }, [store.project.sourceVideoUrl, store.showThumbnails, store.project.isDemoMode]);

  const handleRemoveSilences = async () => {
    const videoPath = store.project.sourceVideoPath;
    if (!videoPath || !isTauriEnvironment()) {
      store.flashNotice('一键去静音需要本地录制的带音轨视频');
      return;
    }
    setCuttingSilence(true);
    try {
      const silences = await detectAudioSilences(videoPath, -32, 0.65);
      if (silences.length === 0) {
        store.flashNotice('未检测到超过 0.65 秒的明显静音气口');
        return;
      }
      store.commitProject((prev) => ({
        ...prev,
        segments: removeSilencesFromSegments(prev.segments, silences, 0.08, () => nextUid('seg')),
      }));
      const savedSec = silences.reduce((acc, s) => acc + s.duration, 0);
      store.flashNotice(`已自动剪除 ${silences.length} 处静音气口（共省去 ${savedSec.toFixed(1)}s）`);
    } finally {
      setCuttingSilence(false);
    }
  };

  const snapTargets = [
    0,
    totalDuration,
    store.currentTime,
    ...resolvedSegments.flatMap((s) => [s.outputStart, s.outputEnd]),
    ...store.project.markers.map((m) => m.time),
  ];

  const isMultiSelected = (kind: string, id: string) =>
    store.multiSelection.some((m) => m.kind === kind && m.id === id);

  const isGrouped = (kind: string, id: string) =>
    (store.project.clipGroups ?? []).some((g) =>
      g.members.some((m) => m.kind === kind && m.id === id)
    );

  const snapIfEnabled = (t: number) =>
    store.magneticSnap ? snapTimeToTargets(t, snapTargets, 0.16) : t;

  useEffect(() => {
    const onPointerMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;

      const dx = e.clientX - drag.startClientX;
      if (Math.abs(dx) > 3) drag.moved = true;
      if (!drag.moved) return;

      const deltaSec = dx / pxPerSec;
      const minLen = 0.35;

      if (drag.kind === 'segment') {
        const stepDelta = deltaSec - lastSegmentDeltaRef.current;
        if (Math.abs(stepDelta) >= 0.05) {
          lastSegmentDeltaRef.current = deltaSec;
          const edge = drag.mode === 'resize-left' ? 'start' : 'end';
          store.trimSegment(drag.id, edge, Number(stepDelta.toFixed(2)));
        }
        return;
      }

      const origDur = Math.max(minLen, drag.origEnd - drag.origStart);
      let nextStart = drag.origStart;
      let nextEnd = drag.origEnd;

      if (drag.mode === 'move') {
        nextStart = Math.max(0, Math.min(totalDuration - origDur, drag.origStart + deltaSec));
        nextStart = snapIfEnabled(nextStart);
        nextEnd = nextStart + origDur;
      } else if (drag.mode === 'resize-left') {
        nextStart = Math.max(0, Math.min(drag.origEnd - minLen, drag.origStart + deltaSec));
        nextStart = snapIfEnabled(nextStart);
      } else {
        nextEnd = Math.max(drag.origStart + minLen, Math.min(totalDuration, drag.origEnd + deltaSec));
        nextEnd = snapIfEnabled(nextEnd);
      }

      const s = Number(nextStart.toFixed(2));
      const en = Number(nextEnd.toFixed(2));

      if (drag.kind === 'zoom') {
        store.updateZoomClip(drag.id, { startTime: s, endTime: en });
      } else if (drag.kind === 'screen3d') {
        store.updateScreen3DClip(drag.id, {
          startTime: s,
          duration: Number(Math.max(minLen, en - s).toFixed(2)),
        });
      } else if (drag.kind === 'motion') {
        store.updateHtmlMotion(drag.id, { startTime: s, endTime: en });
      } else if (drag.kind === 'subtitle') {
        store.updateSubtitleCue(drag.id, { startTime: s, endTime: en });
      }
    };

    const onPointerUp = () => {
      dragRef.current = null;
      lastSegmentDeltaRef.current = 0;
    };

    window.addEventListener('mousemove', onPointerMove);
    window.addEventListener('mouseup', onPointerUp);
    return () => {
      window.removeEventListener('mousemove', onPointerMove);
      window.removeEventListener('mouseup', onPointerUp);
    };
  }, [pxPerSec, totalDuration, store]);

  const beginDrag = (
    e: React.MouseEvent,
    kind: DragKind,
    id: string,
    mode: DragMode,
    origStart: number,
    origEnd: number
  ) => {
    e.stopPropagation();
    e.preventDefault();
    store.setSelection({ kind, id });
    lastSegmentDeltaRef.current = 0;
    dragRef.current = {
      kind,
      id,
      mode,
      startClientX: e.clientX,
      origStart,
      origEnd,
      moved: false,
    };
  };

  const handleRulerSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rawTime = Math.max(0, Math.min(totalDuration, (e.clientX - rect.left) / pxPerSec));
    const finalTime = snapIfEnabled(rawTime);
    store.setCurrentTime(finalTime);
  };

  const tickStep = pxPerSec >= 60 ? 1 : pxPerSec >= 34 ? 2 : 5;
  const ticks: number[] = [];
  for (let t = 0; t <= Math.ceil(totalDuration); t += tickStep) {
    ticks.push(t);
  }

  return (
    <section className="timeline-panel">
      <div className="timeline-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div className="tab-strip">
            <button
              className={`tab-btn ${store.timelineTool === 'select' ? 'active' : ''}`}
              onClick={() => store.setTimelineTool('select')}
              title="选择工具 (V)"
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <IconCursor size={12} /> 选择
              </span>
            </button>
            <button
              className={`tab-btn ${store.timelineTool === 'cut' ? 'active' : ''}`}
              onClick={() => store.setTimelineTool('cut')}
              title="切割工具 (C)"
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <IconScissors size={12} /> 切割
              </span>
            </button>
          </div>

          <div className="divider-v" />

          <button className="icon-btn" onClick={store.splitAtPlayhead} title="在播放头分割 (Ctrl+B)">
            <IconScissors size={13} />
            <span>分割</span>
          </button>
          <button
            className="icon-btn"
            onClick={store.insertFreezeFrame}
            title="在播放头插入 2 秒定格帧"
          >
            <IconSnowflake size={13} />
            <span>定格帧</span>
          </button>
          <button
            className="icon-btn"
            disabled={store.project.segments.length === 0}
            onClick={() => store.addMarkerAtPlayhead()}
            title="在播放头打标记 (Ctrl+Alt+M)"
          >
            <span>打标记</span>
          </button>
          <button
            className="icon-btn"
            disabled={cuttingSilence || !store.project.sourceVideoPath}
            onClick={() => void handleRemoveSilences()}
            title="使用 FFmpeg silencedetect 自动检测并剪除静音气口"
          >
            <span>{cuttingSilence ? '检测中...' : '去静音'}</span>
          </button>
          <button
            className="icon-btn"
            disabled={store.selection.kind === 'none'}
            onClick={store.deleteSelectedItem}
            title="删除选中项 / 波纹删剪 (Delete)"
          >
            <IconTrash size={13} />
            <span>删剪</span>
          </button>
          {store.multiSelection.length >= 2 && (
            <>
              <button className="chip-btn active" onClick={store.groupSelectedClips}>
                编组 ({store.multiSelection.length})
              </button>
              <button
                className="chip-btn"
                onClick={() => store.alignSelectedClips('earliest')}
              >
                左对齐
              </button>
            </>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            className={`icon-btn ${store.showThumbnails ? 'active' : ''}`}
            onClick={() => store.setShowThumbnails((v) => !v)}
          >
            图画
          </button>
          <button
            className={`icon-btn ${store.showWaveforms ? 'active' : ''}`}
            onClick={() => store.setShowWaveforms((v) => !v)}
          >
            波形
          </button>
          <button
            className={`icon-btn ${store.magneticSnap ? 'active' : ''}`}
            onClick={() => store.setMagneticSnap((v) => !v)}
            title="边界自动吸附"
          >
            <IconMagnet size={13} />
            <span>吸附</span>
          </button>
          <div className="divider-v" />
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>缩放</span>
          <input
            type="range"
            className="range-slider"
            style={{ width: 88 }}
            min={24}
            max={110}
            value={store.timelineZoom}
            onChange={(e) => store.setTimelineZoom(Number(e.target.value))}
          />
        </div>
      </div>

      <div className="timeline-body">
        <div className="track-headers">
          <div className="track-header-cell" style={{ height: 24 }}>
            <span>时间轴</span>
            {store.project.markers.length > 0 && (
              <span className="tabular" style={{ color: 'var(--amber)' }}>
                {store.project.markers.length} 标
              </span>
            )}
          </div>
          <div className="track-header-cell" style={{ height: 30 }}>
            <span>字幕</span>
            <span className="tabular">{store.project.subtitles.length}</span>
          </div>
          <div className="track-header-cell" style={{ height: 30 }}>
            <span>画面叠加</span>
            <span className="tabular">{store.project.htmlMotions.length}</span>
          </div>
          <div className="track-header-cell" style={{ height: 48 }}>
            <span>主轨道</span>
            <span className="tabular">{resolvedSegments.length}</span>
          </div>
          <div className="track-header-cell" style={{ height: 28 }}>
            <span>缩放</span>
            <span className="tabular">{store.project.zoomClips.length}</span>
          </div>
          <div className="track-header-cell" style={{ height: 28 }}>
            <span>3D 运镜</span>
            <span className="tabular">{store.project.screen3DClips.length}</span>
          </div>
        </div>

        <div className="track-lanes-scroll">
          <div className="track-lanes-inner" style={{ width: trackWidth }}>
            {/* Ruler & Interactive Recording Markers */}
            <div className="time-ruler" onClick={handleRulerSeek}>
              {ticks.map((sec) => (
                <div
                  key={sec}
                  className="ruler-tick tabular"
                  style={{ left: sec * pxPerSec }}
                >
                  {Math.floor(sec / 60)}:{String(sec % 60).padStart(2, '0')}
                </div>
              ))}
              {store.project.markers.map((mk) => (
                <button
                  key={mk.id}
                  className="timeline-marker-pin"
                  title={`${mk.label}（单击跳转，双击删除）`}
                  style={{ left: mk.time * pxPerSec - 5 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    store.setCurrentTime(mk.time);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    store.deleteMarker(mk.id);
                  }}
                />
              ))}
            </div>

            {/* Subtitles Track */}
            <div className="track-lane" style={{ height: 30 }}>
              {store.project.subtitles.map((sub) => (
                <div
                  key={sub.id}
                  className={`clip-block clip-subtitle ${
                    (store.selection.kind === 'subtitle' && store.selection.id === sub.id) || isMultiSelected('subtitle', sub.id)
                      ? 'selected'
                      : ''
                  }`}
                  style={{
                    left: sub.startTime * pxPerSec,
                    width: Math.max(24, (sub.endTime - sub.startTime) * pxPerSec),
                  }}
                  onMouseDown={(e) =>
                    beginDrag(e, 'subtitle', sub.id, 'move', sub.startTime, sub.endTime)
                  }
                  onClick={(e) => {
                    if (e.shiftKey) {
                      store.toggleMultiSelect('subtitle', sub.id);
                      return;
                    }
                    store.clearMultiSelection();
                    store.setSelection({ kind: 'subtitle', id: sub.id });
                    store.setCurrentTime(sub.startTime + 0.05);
                  }}
                >
                  <div
                    className="clip-resize-handle left"
                    onMouseDown={(e) =>
                      beginDrag(e, 'subtitle', sub.id, 'resize-left', sub.startTime, sub.endTime)
                    }
                  />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {sub.primaryText}
                  </span>
                  <div
                    className="clip-resize-handle right"
                    onMouseDown={(e) =>
                      beginDrag(e, 'subtitle', sub.id, 'resize-right', sub.startTime, sub.endTime)
                    }
                  />
                </div>
              ))}
            </div>

            {/* HTML Motion Overlay Track */}
            <div className="track-lane" style={{ height: 30 }}>
              {store.project.htmlMotions.map((mo) => (
                <div
                  key={mo.id}
                  className={`clip-block clip-motion ${
                    (store.selection.kind === 'motion' && store.selection.id === mo.id) || isMultiSelected('motion', mo.id)
                      ? 'selected'
                      : ''
                  }`}
                  style={{
                    left: mo.startTime * pxPerSec,
                    width: Math.max(36, (mo.endTime - mo.startTime) * pxPerSec),
                  }}
                  onMouseDown={(e) =>
                    beginDrag(e, 'motion', mo.id, 'move', mo.startTime, mo.endTime)
                  }
                  onClick={(e) => {
                    if (e.shiftKey) {
                      store.toggleMultiSelect('motion', mo.id);
                      return;
                    }
                    store.clearMultiSelection();
                    store.setSelection({ kind: 'motion', id: mo.id });
                    store.setCurrentTime(mo.startTime + 0.1);
                  }}
                >
                  <div
                    className="clip-resize-handle left"
                    onMouseDown={(e) =>
                      beginDrag(e, 'motion', mo.id, 'resize-left', mo.startTime, mo.endTime)
                    }
                  />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{mo.name}{isGrouped('motion', mo.id) ? ' · 组' : ''}</span>
                  <div
                    className="clip-resize-handle right"
                    onMouseDown={(e) =>
                      beginDrag(e, 'motion', mo.id, 'resize-right', mo.startTime, mo.endTime)
                    }
                  />
                </div>
              ))}
            </div>

            {/* Main Recording Segments Track */}
            <div className="track-lane" style={{ height: 48 }}>
              {resolvedSegments.map((seg) => {
                const isSel = store.selection.kind === 'segment' && store.selection.id === seg.id;
                const widthPx = Math.max(30, seg.outputDuration * pxPerSec - 2);
                return (
                  <div
                    key={seg.id}
                    className={`clip-block clip-main ${seg.isFreezeFrame ? 'freeze' : ''} ${
                      isSel ? 'selected' : ''
                    }`}
                    style={{
                      left: seg.outputStart * pxPerSec,
                      width: widthPx,
                      flexDirection: 'column',
                      alignItems: 'stretch',
                      justifyContent: 'space-between',
                      padding: '4px 10px',
                    }}
                    onClick={(e) => {
                      if (store.timelineTool === 'cut') {
                        const rect = e.currentTarget.parentElement!.getBoundingClientRect();
                        const clickTime = (e.clientX - rect.left) / pxPerSec;
                        store.setCurrentTime(clickTime);
                        setTimeout(() => store.splitAtPlayhead(), 0);
                      } else {
                        store.setSelection({ kind: 'segment', id: seg.id });
                      }
                    }}
                  >
                    {!seg.isFreezeFrame && (
                      <div
                        className="clip-resize-handle left"
                        title="拖拽裁剪入点"
                        onMouseDown={(e) =>
                          beginDrag(
                            e,
                            'segment',
                            seg.id,
                            'resize-left',
                            seg.outputStart,
                            seg.outputEnd
                          )
                        }
                      />
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                      <span>
                        {seg.label}
                        {seg.playbackRate !== 1 ? ` · ${seg.playbackRate}x` : ''}
                      </span>
                      <span className="tabular" style={{ opacity: 0.8 }}>
                        {seg.outputDuration.toFixed(1)}s
                      </span>
                    </div>
                    {store.showThumbnails && filmstripFrames.length > 0 && !seg.isFreezeFrame && (
                      <div
                        style={{
                          position: 'absolute',
                          inset: 0,
                          display: 'flex',
                          opacity: 0.28,
                          pointerEvents: 'none',
                          overflow: 'hidden',
                          borderRadius: 5,
                        }}
                      >
                        {filmstripFrames.map((frameUrl, idx) => (
                          <img
                            key={idx}
                            src={frameUrl}
                            alt=""
                            style={{ height: '100%', flex: 1, objectFit: 'cover' }}
                          />
                        ))}
                      </div>
                    )}
                    {store.showWaveforms && !seg.isFreezeFrame && (
                      waveformPeaks.length > 0 && store.project.sourceDuration > 0 ? (
                        <div
                          style={{
                            position: 'relative',
                            zIndex: 1,
                            height: 12,
                            display: 'flex',
                            alignItems: 'flex-end',
                            gap: 1,
                            opacity: 0.85,
                          }}
                        >
                          {(() => {
                            const total = store.project.sourceDuration;
                            const startIdx = Math.floor((seg.sourceStart / total) * waveformPeaks.length);
                            const endIdx = Math.max(
                              startIdx + 1,
                              Math.ceil((seg.sourceEnd / total) * waveformPeaks.length)
                            );
                            const slice = waveformPeaks.slice(startIdx, endIdx);
                            return slice.map((pk, idx) => (
                              <span
                                key={idx}
                                style={{
                                  flex: 1,
                                  height: `${Math.max(12, Math.round(pk * 100))}%`,
                                  background: 'rgba(255,255,255,0.85)',
                                  borderRadius: 1,
                                }}
                              />
                            ));
                          })()}
                        </div>
                      ) : (
                        <div
                          style={{
                            position: 'relative',
                            zIndex: 1,
                            height: 10,
                            opacity: 0.55,
                            backgroundImage:
                              'repeating-linear-gradient(90deg, rgba(255,255,255,0.75) 0 2px, transparent 2px 5px)',
                            borderRadius: 2,
                          }}
                        />
                      )
                    )}
                    {!seg.isFreezeFrame && (
                      <div
                        className="clip-resize-handle right"
                        title="拖拽裁剪出点"
                        onMouseDown={(e) =>
                          beginDrag(
                            e,
                            'segment',
                            seg.id,
                            'resize-right',
                            seg.outputStart,
                            seg.outputEnd
                          )
                        }
                      />
                    )}
                  </div>
                );
              })}
            </div>

            {/* Zoom Track */}
            <div className="track-lane" style={{ height: 28 }}>
              {store.project.zoomClips.map((z) => (
                <div
                  key={z.id}
                  className={`clip-block clip-zoom ${
                    (store.selection.kind === 'zoom' && store.selection.id === z.id) || isMultiSelected('zoom', z.id) ? 'selected' : ''
                  }`}
                  style={{
                    left: z.startTime * pxPerSec,
                    width: Math.max(28, (z.endTime - z.startTime) * pxPerSec),
                  }}
                  onMouseDown={(e) => beginDrag(e, 'zoom', z.id, 'move', z.startTime, z.endTime)}
                  onClick={(e) => {
                    if (e.shiftKey) {
                      store.toggleMultiSelect('zoom', z.id);
                      return;
                    }
                    store.clearMultiSelection();
                    store.setSelection({ kind: 'zoom', id: z.id });
                    store.setCurrentTime(z.startTime + 0.15);
                  }}
                >
                  <div
                    className="clip-resize-handle left"
                    onMouseDown={(e) =>
                      beginDrag(e, 'zoom', z.id, 'resize-left', z.startTime, z.endTime)
                    }
                  />
                  <span className="tabular" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {z.scale.toFixed(1)}x · {z.origin === 'automatic' ? '自动' : '手动'}{isGrouped('zoom', z.id) ? ' · 组' : ''}
                  </span>
                  <div
                    className="clip-resize-handle right"
                    onMouseDown={(e) =>
                      beginDrag(e, 'zoom', z.id, 'resize-right', z.startTime, z.endTime)
                    }
                  />
                </div>
              ))}
            </div>

            {/* Screen 3D Track */}
            <div className="track-lane" style={{ height: 28 }}>
              {store.project.screen3DClips.map((c) => (
                <div
                  key={c.id}
                  className={`clip-block clip-3d ${
                    (store.selection.kind === 'screen3d' && store.selection.id === c.id) || isMultiSelected('screen3d', c.id)
                      ? 'selected'
                      : ''
                  }`}
                  style={{
                    left: c.startTime * pxPerSec,
                    width: Math.max(36, c.duration * pxPerSec),
                  }}
                  onMouseDown={(e) =>
                    beginDrag(e, 'screen3d', c.id, 'move', c.startTime, c.startTime + c.duration)
                  }
                  onClick={(e) => {
                    if (e.shiftKey) {
                      store.toggleMultiSelect('screen3d', c.id);
                      return;
                    }
                    store.clearMultiSelection();
                    store.setSelection({ kind: 'screen3d', id: c.id });
                    store.setCurrentTime(c.startTime + 0.2);
                  }}
                >
                  <div
                    className="clip-resize-handle left"
                    onMouseDown={(e) =>
                      beginDrag(
                        e,
                        'screen3d',
                        c.id,
                        'resize-left',
                        c.startTime,
                        c.startTime + c.duration
                      )
                    }
                  />
                  <span className="tabular" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    3D · {c.duration.toFixed(1)}s{isGrouped('screen3d', c.id) ? ' · 组' : ''}
                  </span>
                  <div
                    className="clip-resize-handle right"
                    onMouseDown={(e) =>
                      beginDrag(
                        e,
                        'screen3d',
                        c.id,
                        'resize-right',
                        c.startTime,
                        c.startTime + c.duration
                      )
                    }
                  />
                </div>
              ))}
            </div>

            {/* Playhead */}
            <div
              className="playhead-line"
              style={{ left: store.currentTime * pxPerSec }}
            >
              <div className="playhead-cap" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
