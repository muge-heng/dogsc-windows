import React, { useEffect, useState } from 'react';
import {
  closeCurrentWindow,
  listCaptureSources,
  openEditorWindow,
  setWindowExcludeFromCapture,
  startDraggingCurrentWindow,
  startNativeRecording,
  stopNativeRecording,
  type CaptureSourceItem,
} from '../bridge/nativeBridge';
import { IconClose, IconFolder, IconRecord } from './Icons';

export const FloatingRecorderApp: React.FC = () => {
  const [sources, setSources] = useState<CaptureSourceItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [fps, setFps] = useState<30 | 60>(60);
  const [countdown, setCountdown] = useState(false);
  const [status, setStatus] = useState<'idle' | 'counting' | 'recording' | 'saving'>('idle');
  const [countVal, setCountVal] = useState(3);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.add('transparent-window');
    document.body.classList.add('transparent-window');
    void setWindowExcludeFromCapture(true);

    listCaptureSources().then((list) => {
      setSources(list);
      if (list.length > 0) setSelectedId(list[0].id);
    });
  }, []);

  useEffect(() => {
    if (status !== 'recording') return;
    const start = performance.now();
    const timer = window.setInterval(() => {
      setElapsedSec((performance.now() - start) / 1000);
    }, 100);
    return () => window.clearInterval(timer);
  }, [status]);

  const activeSource = sources.find((s) => s.id === selectedId) ?? sources[0];

  const beginCapture = async () => {
    if (!activeSource) return;
    setErrorMsg(null);
    try {
      await startNativeRecording(activeSource, fps, 'auto');
      setElapsedSec(0);
      setStatus('recording');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '无法启动原生录制');
      setStatus('idle');
    }
  };

  const handleStart = () => {
    if (!countdown) {
      void beginCapture();
      return;
    }
    setStatus('counting');
    setCountVal(3);
    let c = 3;
    const iv = window.setInterval(() => {
      c -= 1;
      if (c <= 0) {
        window.clearInterval(iv);
        void beginCapture();
      } else {
        setCountVal(c);
      }
    }, 800);
  };

  const handleStop = async () => {
    setStatus('saving');
    try {
      const payload = await stopNativeRecording();
      setStatus('idle');
      await openEditorWindow(payload);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存录制失败');
      setStatus('idle');
    }
  };

  return (
    <div
      className="desktop-island-root"
      onMouseDown={(e) => {
        const tag = (e.target as HTMLElement).tagName;
        if (tag !== 'BUTTON' && tag !== 'SELECT' && tag !== 'OPTION') {
          void startDraggingCurrentWindow();
        }
      }}
    >
      <div className="desktop-island-pill">
        <div
          className="island-drag-grip"
          title="按住拖动悬浮录制条"
          onMouseDown={() => void startDraggingCurrentWindow()}
        >
          <img src="/app-icon.png" alt="DogSC" style={{ width: 20, height: 20, borderRadius: 5 }} />
        </div>

        {status === 'recording' ? (
          <>
            <span className="rec-live-dot" />
            <span className="tabular" style={{ fontWeight: 600, fontSize: 13, minWidth: 52 }}>
              {elapsedSec.toFixed(1)}s
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
              {activeSource?.name ?? '桌面'} · {fps} FPS · 防录屏已开启
            </span>
            <button className="rec-start-btn" onClick={handleStop}>
              停止并剪辑
            </button>
          </>
        ) : status === 'saving' ? (
          <div style={{ padding: '0 16px', fontWeight: 500 }}>正在封装 MP4 与鼠标轨迹...</div>
        ) : status === 'counting' ? (
          <div style={{ padding: '0 22px', fontWeight: 600 }}>倒计时 {countVal} ...</div>
        ) : (
          <>
            <select
              className="island-select"
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              title="选择录制的显示器或应用窗口"
            >
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.kind === 'window' ? `窗口 · ${s.name}` : s.name}
                </option>
              ))}
            </select>

            <button
              className={`chip-btn tabular ${fps === 60 ? 'active' : ''}`}
              onClick={() => setFps((f) => (f === 60 ? 30 : 60))}
              title="切换录制帧率 (30 / 60 FPS)"
            >
              {fps} FPS
            </button>

            <button
              className={`chip-btn ${countdown ? 'active' : ''}`}
              onClick={() => setCountdown((v) => !v)}
            >
              倒计时
            </button>

            <button className="rec-start-btn" onClick={handleStart}>
              <IconRecord size={14} />
              <span>开始录制</span>
            </button>

            <div className="divider-v" />

            <button
              className="icon-btn"
              onClick={() => void openEditorWindow()}
              title="打开项目与编辑器"
            >
              <IconFolder size={14} />
              <span>编辑器</span>
            </button>

            <button
              className="icon-btn"
              onClick={() => void closeCurrentWindow()}
              title="退出 DogSC"
            >
              <IconClose size={14} />
            </button>
          </>
        )}
      </div>

      {errorMsg && <div className="island-error-bar">{errorMsg}</div>}
    </div>
  );
};
