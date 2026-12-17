import React, { useRef } from 'react';
import { estimatePerformanceScore } from '../core/performance';
import type { EditorStore } from '../store/editorStore';
import {
  IconExport,
  IconFolder,
  IconGauge,
  IconMoon,
  IconRecord,
  IconRedo,
  IconSun,
  IconUndo,
} from './Icons';

interface TopBarProps {
  store: EditorStore;
  onOpenRecorder: () => void;
  onOpenPerformance: () => void;
  onOpenExport: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  store,
  onOpenRecorder,
  onOpenPerformance,
  onOpenExport,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const perfScore = estimatePerformanceScore(store.performanceConfig);

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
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

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand-mark">
          <img src="/app-icon.png" alt="DogSC" />
        </div>
        <input
          className="project-title-input"
          value={store.project.name}
          onChange={(e) =>
            store.setProject((prev) => ({ ...prev, name: e.target.value }))
          }
          aria-label="项目名称"
        />
        <div className="divider-v" />
        <button
          className="icon-btn"
          disabled={!store.canUndo}
          onClick={store.undo}
          title="撤销 (Ctrl+Z)"
        >
          <IconUndo />
        </button>
        <button
          className="icon-btn"
          disabled={!store.canRedo}
          onClick={store.redo}
          title="重做 (Ctrl+Shift+Z)"
        >
          <IconRedo />
        </button>
        <div className="divider-v" />
        <button className="pill-btn record-trigger" onClick={onOpenRecorder}>
          <IconRecord size={14} />
          <span>新建录制</span>
        </button>
        <button
          className="icon-btn"
          onClick={() => fileInputRef.current?.click()}
          title="导入本地视频 (MP4 / WebM / MOV)"
        >
          <IconFolder size={14} />
          <span>导入视频</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="video/mp4,video/webm,video/quicktime,video/*"
          style={{ display: 'none' }}
          onChange={handleImportFile}
        />
      </div>

      <div className="topbar-right">
        <button
          className="pill-btn perf-pill"
          onClick={onOpenPerformance}
          title="调控 CPU / 显卡 / 内存性能消耗"
        >
          <span className={`perf-dot ${perfScore.loadTier}`} />
          <IconGauge size={14} />
          <span>性能 · {perfScore.label}</span>
        </button>

        <button
          className="icon-btn"
          onClick={() => store.setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          title={store.theme === 'light' ? '切换到深色外观' : '切换到浅色外观'}
        >
          {store.theme === 'light' ? <IconMoon size={15} /> : <IconSun size={15} />}
        </button>

        <button className="export-btn" onClick={onOpenExport}>
          <IconExport size={14} />
          <span>导出</span>
        </button>
      </div>
    </header>
  );
};
