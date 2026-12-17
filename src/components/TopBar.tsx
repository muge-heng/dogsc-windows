import React, { useRef } from 'react';
import {
  closeCurrentWindow,
  isTauriEnvironment,
  minimizeCurrentWindow,
  showRecorderIsland,
  startDraggingCurrentWindow,
  toggleMaximizeCurrentWindow,
  toggleMemoWindow,
} from '../bridge/nativeBridge';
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
  onOpenPerformance: () => void;
  onOpenExport: () => void;
  onOpenShortcuts: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  store,
  onOpenPerformance,
  onOpenExport,
  onOpenShortcuts,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const perfScore = estimatePerformanceScore(store.performanceConfig);
  const isNative = isTauriEnvironment();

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

  const handleRecordTrigger = () => {
    if (isNative) {
      void showRecorderIsland();
    } else {
      store.flashNotice('桌面悬浮录制岛仅在原生 Windows 11 客户端中运行');
    }
  };

  const handleMemoTrigger = () => {
    if (isNative) {
      void toggleMemoWindow();
    } else {
      store.flashNotice('防录屏悬浮提词器仅在原生 Windows 11 客户端中运行');
    }
  };

  return (
    <header
      className="topbar"
      onMouseDown={(e) => {
        if (isNative && e.target === e.currentTarget) {
          void startDraggingCurrentWindow();
        }
      }}
    >
      <div className="topbar-left">
        <div
          className="brand-mark"
          onMouseDown={() => isNative && void startDraggingCurrentWindow()}
        >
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
        <button className="pill-btn record-trigger" onClick={handleRecordTrigger}>
          <IconRecord size={14} />
          <span>悬浮录制岛</span>
        </button>
        <button
          className="icon-btn"
          onClick={handleMemoTrigger}
          title="打开或隐藏防录屏悬浮提词器"
        >
          <span>提词器</span>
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
          onClick={onOpenShortcuts}
          title="快捷键速查表 (Ctrl+/)"
        >
          <span>快捷键</span>
        </button>

        <button
          className="icon-btn"
          onClick={() => store.setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          title={store.theme === 'light' ? '切换到深色外观' : '切换到浅色外观'}
        >
          {store.theme === 'light' ? <IconMoon size={15} /> : <IconSun size={15} />}
        </button>

        <button
          className="export-btn"
          disabled={store.project.segments.length === 0}
          onClick={onOpenExport}
        >
          <IconExport size={14} />
          <span>导出</span>
        </button>

        {isNative && (
          <div className="win-controls">
            <button
              className="win-ctrl-btn"
              onClick={() => void minimizeCurrentWindow()}
              title="最小化"
            >
              &#8211;
            </button>
            <button
              className="win-ctrl-btn"
              onClick={() => void toggleMaximizeCurrentWindow()}
              title="最大化 / 还原"
            >
              &#9633;
            </button>
            <button
              className="win-ctrl-btn win-close"
              onClick={() => void closeCurrentWindow()}
              title="关闭"
            >
              &#10005;
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
