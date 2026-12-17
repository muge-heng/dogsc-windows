import React, { useEffect, useRef, useState } from 'react';
import {
  isTauriEnvironment,
  setWindowExcludeFromCapture,
} from '../bridge/nativeBridge';
import type { PointerEventRecord } from '../core/types';
import type { EditorStore } from '../store/editorStore';
import { IconClose, IconRecord } from './Icons';

interface RecordingIslandProps {
  store: EditorStore;
  onClose: () => void;
}

export const RecordingIsland: React.FC<RecordingIslandProps> = ({ store, onClose }) => {
  const [mode, setMode] = useState<'display' | 'window' | 'area'>('display');
  const [sysAudio, setSysAudio] = useState(true);
  const [micAudio, setMicAudio] = useState(true);
  const [countdown, setCountdown] = useState(false);
  const [showMemo, setShowMemo] = useState(false);
  const [memoText, setMemoText] = useState(
    '讲解提词：先展示一键录屏，再演示自动运镜与三档性能调控。'
  );

  const [status, setStatus] = useState<'idle' | 'counting' | 'recording' | 'done'>('idle');
  const [countVal, setCountVal] = useState(3);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);
  const [capturedDuration, setCapturedDuration] = useState(0);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const pointerEventsRef = useRef<PointerEventRecord[]>([]);
  const startMsRef = useRef<number>(0);

  // Exclude recording island & teleprompter from Windows 11 screen capture when inside Tauri
  useEffect(() => {
    void setWindowExcludeFromCapture(true);
    return () => {
      void setWindowExcludeFromCapture(false);
    };
  }, []);

  // Elapsed timer while recording
  useEffect(() => {
    if (status !== 'recording') return;
    const timer = window.setInterval(() => {
      setElapsedSec((performance.now() - startMsRef.current) / 1000);
    }, 100);
    return () => window.clearInterval(timer);
  }, [status]);

  // Capture pointer events in window while recording (native Tauri uses global Win32 WH_MOUSE_LL)
  useEffect(() => {
    if (status !== 'recording') return;
    const recordPt = (kind: PointerEventRecord['kind'], e: MouseEvent) => {
      const t = (performance.now() - startMsRef.current) / 1000;
      pointerEventsRef.current.push({
        time: Number(t.toFixed(3)),
        location: {
          x: Math.min(Math.max(e.clientX / Math.max(window.innerWidth, 1), 0), 1),
          y: Math.min(Math.max(e.clientY / Math.max(window.innerHeight, 1), 0), 1),
        },
        kind,
      });
    };
    const onMove = (e: MouseEvent) => recordPt('move', e);
    const onDown = (e: MouseEvent) => recordPt(e.button === 2 ? 'rightClick' : 'leftClick', e);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mousedown', onDown);
    };
  }, [status]);

  const beginRealCapture = async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: store.performanceConfig.captureFps, max: 60 },
        },
        audio: sysAudio,
      });

      streamRef.current = stream;
      chunksRef.current = [];
      pointerEventsRef.current = [];

      const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';
      const mr = new MediaRecorder(stream, { mimeType: mime });
      mediaRecorderRef.current = mr;

      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      mr.onstop = () => {
        const dur = Math.max(0.5, (performance.now() - startMsRef.current) / 1000);
        const blob = new Blob(chunksRef.current, { type: mime });
        const url = URL.createObjectURL(blob);
        setCapturedUrl(url);
        setCapturedDuration(dur);
        setStatus('done');
        stream.getTracks().forEach((t) => t.stop());
      };

      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (mr.state !== 'inactive') mr.stop();
      });

      startMsRef.current = performance.now();
      setElapsedSec(0);
      mr.start(250);
      setStatus('recording');
    } catch {
      store.flashNotice('已取消屏幕授权或当前环境不支持屏幕采集');
      setStatus('idle');
    }
  };

  const handleStartClick = () => {
    if (!countdown) {
      void beginRealCapture();
      return;
    }
    setStatus('counting');
    setCountVal(3);
    let c = 3;
    const iv = window.setInterval(() => {
      c -= 1;
      if (c <= 0) {
        window.clearInterval(iv);
        void beginRealCapture();
      } else {
        setCountVal(c);
      }
    }, 800);
  };

  const handleStopClick = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  return (
    <div className="recording-island-wrap">
      {showMemo && (
        <div className="memo-card">
          <div className="control-row" style={{ marginBottom: 6 }}>
            <span style={{ fontSize: 11.5, fontWeight: 600 }}>
              防录屏提词器 / 备忘录
            </span>
            <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
              {isTauriEnvironment() ? 'WDA_EXCLUDEFROMCAPTURE 已生效' : '桌面端自动隐藏'}
            </span>
          </div>
          <textarea
            className="text-field"
            style={{ height: 68, padding: 8, resize: 'none' }}
            value={memoText}
            onChange={(e) => setMemoText(e.target.value)}
          />
        </div>
      )}

      {status === 'done' && capturedUrl ? (
        <div className="recording-island" style={{ gap: 12 }}>
          <span style={{ fontWeight: 600 }}>
            录制完成 · {capturedDuration.toFixed(1)}s
          </span>
          <button
            className="export-btn"
            onClick={() => {
              store.loadImportedMedia(
                `屏幕录制 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`,
                capturedUrl,
                capturedDuration,
                pointerEventsRef.current,
                null
              );
              onClose();
            }}
          >
            打开编辑器
          </button>
          <button className="pill-btn" onClick={() => setStatus('idle')}>
            重新录制
          </button>
          <button className="icon-btn" onClick={onClose}>
            <IconClose size={14} />
          </button>
        </div>
      ) : (
        <div className="recording-island">
          {status === 'recording' ? (
            <>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: 'var(--recording)',
                }}
              />
              <span className="tabular" style={{ fontWeight: 600, minWidth: 54 }}>
                {elapsedSec.toFixed(1)}s
              </span>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                {store.performanceConfig.captureFps} FPS
              </span>
              <button
                className="pill-btn"
                onClick={() => {
                  store.flashNotice(`已添加剪辑标记 @ ${elapsedSec.toFixed(1)}s`);
                }}
              >
                打标记
              </button>
              <button className="rec-start-btn" onClick={handleStopClick}>
                停止录制
              </button>
            </>
          ) : status === 'counting' ? (
            <div style={{ padding: '4px 20px', fontWeight: 600 }}>
              即将开始录制：{countVal} ...
            </div>
          ) : (
            <>
              <div className="tab-strip">
                <button
                  className={`tab-btn ${mode === 'display' ? 'active' : ''}`}
                  onClick={() => setMode('display')}
                >
                  全屏
                </button>
                <button
                  className={`tab-btn ${mode === 'window' ? 'active' : ''}`}
                  onClick={() => setMode('window')}
                >
                  窗口
                </button>
                <button
                  className={`tab-btn ${mode === 'area' ? 'active' : ''}`}
                  onClick={() => setMode('area')}
                >
                  区域
                </button>
              </div>
              <div className="divider-v" />
              <button
                className={`chip-btn ${sysAudio ? 'active' : ''}`}
                onClick={() => setSysAudio((v) => !v)}
              >
                系统音
              </button>
              <button
                className={`chip-btn ${micAudio ? 'active' : ''}`}
                onClick={() => setMicAudio((v) => !v)}
              >
                麦克风
              </button>
              <button
                className={`chip-btn ${countdown ? 'active' : ''}`}
                onClick={() => setCountdown((v) => !v)}
              >
                倒计时
              </button>
              <button
                className={`chip-btn ${showMemo ? 'active' : ''}`}
                onClick={() => setShowMemo((v) => !v)}
              >
                提词器
              </button>
              <div className="divider-v" />
              <button className="rec-start-btn" onClick={handleStartClick}>
                <IconRecord size={14} />
                <span>开始录制</span>
              </button>
              <button className="icon-btn" onClick={onClose} title="收起录制岛">
                <IconClose size={14} />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
