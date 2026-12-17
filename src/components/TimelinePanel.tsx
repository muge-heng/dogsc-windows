import React from 'react';
import {
  getTotalOutputDuration,
  resolveTimelineSegments,
  snapTimeToTargets,
} from '../core/timelineMap';
import type { EditorStore } from '../store/editorStore';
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

export const TimelinePanel: React.FC<TimelinePanelProps> = ({ store }) => {
  const resolvedSegments = resolveTimelineSegments(store.project.segments);
  const totalDuration = Math.max(4, getTotalOutputDuration(store.project.segments));
  const pxPerSec = store.timelineZoom;
  const trackWidth = Math.max(900, Math.ceil((totalDuration + 2) * pxPerSec));

  const snapTargets = [
    0,
    totalDuration,
    ...resolvedSegments.flatMap((s) => [s.outputStart, s.outputEnd]),
    ...store.project.markers.map((m) => m.time),
  ];

  const handleRulerSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rawTime = Math.max(0, Math.min(totalDuration, (e.clientX - rect.left) / pxPerSec));
    const finalTime = store.magneticSnap
      ? snapTimeToTargets(rawTime, snapTargets, 0.16)
      : rawTime;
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
            disabled={store.selection.kind === 'none'}
            onClick={store.deleteSelectedItem}
            title="删除选中项 / 波纹删剪 (Delete)"
          >
            <IconTrash size={13} />
            <span>删剪</span>
          </button>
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
            {/* Ruler */}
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
                <div
                  key={mk.id}
                  title={mk.label}
                  style={{
                    position: 'absolute',
                    left: mk.time * pxPerSec - 3,
                    top: 15,
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: 'var(--amber)',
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
                    store.selection.kind === 'subtitle' && store.selection.id === sub.id
                      ? 'selected'
                      : ''
                  }`}
                  style={{
                    left: sub.startTime * pxPerSec,
                    width: Math.max(24, (sub.endTime - sub.startTime) * pxPerSec),
                  }}
                  onClick={() => {
                    store.setSelection({ kind: 'subtitle', id: sub.id });
                    store.setCurrentTime(sub.startTime + 0.05);
                  }}
                >
                  <span>{sub.primaryText}</span>
                </div>
              ))}
            </div>

            {/* HTML Motion Overlay Track */}
            <div className="track-lane" style={{ height: 30 }}>
              {store.project.htmlMotions.map((mo) => (
                <div
                  key={mo.id}
                  className={`clip-block clip-motion ${
                    store.selection.kind === 'motion' && store.selection.id === mo.id
                      ? 'selected'
                      : ''
                  }`}
                  style={{
                    left: mo.startTime * pxPerSec,
                    width: Math.max(36, (mo.endTime - mo.startTime) * pxPerSec),
                  }}
                  onClick={() => {
                    store.setSelection({ kind: 'motion', id: mo.id });
                    store.setCurrentTime(mo.startTime + 0.1);
                  }}
                >
                  <span>{mo.name}</span>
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
                      padding: '4px 8px',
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
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                      <span>
                        {seg.label}
                        {seg.playbackRate !== 1 ? ` · ${seg.playbackRate}x` : ''}
                      </span>
                      <span className="tabular" style={{ opacity: 0.8 }}>
                        {seg.outputDuration.toFixed(1)}s
                      </span>
                    </div>
                    {store.showWaveforms && !seg.isFreezeFrame && (
                      <div
                        style={{
                          height: 10,
                          opacity: 0.55,
                          backgroundImage:
                            'repeating-linear-gradient(90deg, rgba(255,255,255,0.75) 0 2px, transparent 2px 5px)',
                          borderRadius: 2,
                        }}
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
                    store.selection.kind === 'zoom' && store.selection.id === z.id ? 'selected' : ''
                  }`}
                  style={{
                    left: z.startTime * pxPerSec,
                    width: Math.max(28, (z.endTime - z.startTime) * pxPerSec),
                  }}
                  onClick={() => {
                    store.setSelection({ kind: 'zoom', id: z.id });
                    store.setCurrentTime(z.startTime + 0.15);
                  }}
                >
                  <span className="tabular">
                    {z.scale.toFixed(1)}x · {z.origin === 'automatic' ? '自动' : '手动'}
                  </span>
                </div>
              ))}
            </div>

            {/* Screen 3D Track */}
            <div className="track-lane" style={{ height: 28 }}>
              {store.project.screen3DClips.map((c) => (
                <div
                  key={c.id}
                  className={`clip-block clip-3d ${
                    store.selection.kind === 'screen3d' && store.selection.id === c.id
                      ? 'selected'
                      : ''
                  }`}
                  style={{
                    left: c.startTime * pxPerSec,
                    width: Math.max(36, c.duration * pxPerSec),
                  }}
                  onClick={() => {
                    store.setSelection({ kind: 'screen3d', id: c.id });
                    store.setCurrentTime(c.startTime + 0.2);
                  }}
                >
                  <span className="tabular">
                    3D · {c.duration.toFixed(1)}s
                  </span>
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
