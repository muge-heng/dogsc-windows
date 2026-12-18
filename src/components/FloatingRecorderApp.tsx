import React, { useEffect, useRef, useState } from 'react';
import {
  closeCurrentWindow,
  isTauriEnvironment,
  listAudioDevices,
  listCaptureSources,
  openAreaPicker,
  openEditorWindow,
  saveSidecarWebcam,
  setWindowExcludeFromCapture,
  startDraggingCurrentWindow,
  startNativeRecording,
  stopNativeRecording,
  toggleMemoWindow,
  type AudioDeviceInfo,
  type CaptureSourceItem,
  type SelectedAreaPayload,
} from '../bridge/nativeBridge';
import { IconClose, IconFolder, IconRecord } from './Icons';

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, Array.from(slice));
  }
  return btoa(binary);
}

export const FloatingRecorderApp: React.FC = () => {
  const [sources, setSources] = useState<CaptureSourceItem[]>([]);
  const [audioDevices, setAudioDevices] = useState<AudioDeviceInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [customArea, setCustomArea] = useState<CaptureSourceItem | null>(null);

  const [fps, setFps] = useState<30 | 60>(60);
  const [recordSystemAudio, setRecordSystemAudio] = useState(true);
  const [recordMic, setRecordMic] = useState(false);
  const [recordWebcam, setRecordWebcam] = useState(false);
  const [memoVisible, setMemoVisible] = useState(false);

  const [countdownSec, setCountdownSec] = useState<0 | 3 | 5>(0);
  const [countdownRemaining, setCountdownRemaining] = useState(0);
  const [status, setStatus] = useState<'idle' | 'countdown' | 'recording' | 'saving'>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const camRecorderRef = useRef<MediaRecorder | null>(null);
  const camChunksRef = useRef<Blob[]>([]);
  const camStreamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    document.documentElement.classList.add('transparent-window');
    document.body.classList.add('transparent-window');
    void setWindowExcludeFromCapture(true);

    listCaptureSources().then((list) => {
      setSources(list);
      if (list.length > 0) setSelectedId(list[0].id);
    });
    listAudioDevices().then(setAudioDevices);

    if (!isTauriEnvironment()) return;
    let unlisten: (() => void) | null = null;
    import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<SelectedAreaPayload>('area-selected', (event) => {
          const a = event.payload;
          if (!a || a.width < 32 || a.height < 32) return;
          const areaItem: CaptureSourceItem = {
            id: 'custom-area',
            name: `自定义区域 (${a.width}x${a.height})`,
            kind: 'area',
            x: a.x,
            y: a.y,
            width: a.width,
            height: a.height,
            monitorIndex: 1,
          };
          setCustomArea(areaItem);
          setSelectedId('custom-area');
        })
      )
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    if (status !== 'recording') return;
    const start = performance.now();
    const timer = window.setInterval(() => {
      setElapsedSec((performance.now() - start) / 1000);
    }, 100);
    return () => window.clearInterval(timer);
  }, [status]);


  const statusRef = useRef(status);
  statusRef.current = status;
  const startRef = useRef<() => void>(() => {});
  const stopRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let unlisten: (() => void) | null = null;
    import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen('global-hotkey-record', () => {
          if (statusRef.current === 'idle') startRef.current();
          else if (statusRef.current === 'recording') void stopRef.current();
        })
      )
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const allSources = customArea ? [customArea, ...sources] : sources;
  const activeSource = allSources.find((s) => s.id === selectedId) ?? allSources[0];
  const defaultMicName = audioDevices.find((d) => d.kind === 'mic')?.name ?? null;

  const startWebcamCaptureIfEnabled = async () => {
    if (!recordWebcam) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 640 }, frameRate: { ideal: 30 } },
        audio: false,
      });
      camStreamRef.current = stream;
      camChunksRef.current = [];
      const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';
      const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2_500_000 });
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) camChunksRef.current.push(e.data);
      };
      rec.start(500);
      camRecorderRef.current = rec;
    } catch {
      setErrorMsg('无法访问摄像头，本次仅录制屏幕');
    }
  };

  const stopWebcamCapture = async (): Promise<Blob | null> => {
    const rec = camRecorderRef.current;
    const stream = camStreamRef.current;
    camRecorderRef.current = null;
    camStreamRef.current = null;
    if (!rec) {
      stream?.getTracks().forEach((t) => t.stop());
      return null;
    }
    const blob = await new Promise<Blob>((resolve) => {
      rec.onstop = () =>
        resolve(new Blob(camChunksRef.current, { type: rec.mimeType || 'video/webm' }));
      if (rec.state !== 'inactive') rec.stop();
      else resolve(new Blob(camChunksRef.current, { type: 'video/webm' }));
    });
    stream?.getTracks().forEach((t) => t.stop());
    return blob.size > 0 ? blob : null;
  };

  const handleToggleMemo = async () => {
    const visible = await toggleMemoWindow();
    setMemoVisible(visible);
  };

  const countdownTimerRef = useRef<number | null>(null);

  const launchRecordingNow = async () => {
    if (!activeSource) return;
    setErrorMsg(null);
    try {
      await startWebcamCaptureIfEnabled();
      await startNativeRecording({
        source: activeSource,
        fps,
        encoder: 'auto',
        recordSystemAudio,
        recordMic,
        micDeviceName: defaultMicName,
      });
      setElapsedSec(0);
      setStatus('recording');
    } catch (err) {
      await stopWebcamCapture();
      const detail = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err || '');
      setErrorMsg(detail || '无法启动 WGC 原生录制');
      setStatus('idle');
    }
  };

  const handleStart = () => {
    if (!activeSource) return;
    if (countdownSec === 0) {
      void launchRecordingNow();
      return;
    }
    setErrorMsg(null);
    setCountdownRemaining(countdownSec);
    setStatus('countdown');
    let left = countdownSec;
    countdownTimerRef.current = window.setInterval(() => {
      left -= 1;
      if (left <= 0) {
        if (countdownTimerRef.current) {
          window.clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
        }
        void launchRecordingNow();
      } else {
        setCountdownRemaining(left);
      }
    }, 1000);
  };

  const cancelCountdown = () => {
    if (countdownTimerRef.current) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    setStatus('idle');
  };

  const handleStop = async () => {
    setStatus('saving');
    try {
      const [payload, camBlob] = await Promise.all([
        stopNativeRecording(),
        stopWebcamCapture(),
      ]);

      if (camBlob && payload.videoPath) {
        try {
          const b64 = await blobToBase64(camBlob);
          const camPath = await saveSidecarWebcam(payload.videoPath, b64);
          payload.webcamPath = camPath;
        } catch {
          // ignore webcam save failure
        }
      }

      setStatus('idle');
      await openEditorWindow(payload);
    } catch (err) {
      const detail = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err || '');
      setErrorMsg(detail || '保存录制失败');
      setStatus('idle');
    }
  };

  startRef.current = handleStart;
  stopRef.current = handleStop;

  const handleDragMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, select, option, input, textarea')) return;
    e.preventDefault();
    void startDraggingCurrentWindow();
  };

  return (
    <div
      className="desktop-island-root"
      data-tauri-drag-region
      onMouseDown={handleDragMouseDown}
    >
      <div className="desktop-island-pill" data-tauri-drag-region>
        <div
          className="island-drag-grip"
          data-tauri-drag-region
          title="按住此处或空白区域拖动悬浮录制条"
        >
          <svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">
            <circle cx="3" cy="3" r="1.25" />
            <circle cx="7" cy="3" r="1.25" />
            <circle cx="3" cy="8" r="1.25" />
            <circle cx="7" cy="8" r="1.25" />
            <circle cx="3" cy="13" r="1.25" />
            <circle cx="7" cy="13" r="1.25" />
          </svg>
          <img
            src="/app-icon.png"
            alt="DogSC"
            draggable={false}
            style={{ width: 20, height: 20, borderRadius: 5, pointerEvents: 'none' }}
          />
        </div>

        {status === 'countdown' ? (
          <>
            <span className="rec-live-dot" />
            <span className="tabular" style={{ fontWeight: 700, fontSize: 15, padding: '0 8px' }}>
              {countdownRemaining}s 后开始录制...
            </span>
            <button className="chip-btn" onClick={cancelCountdown}>
              取消
            </button>
          </>
        ) : status === 'recording' ? (
          <>
            <span className="rec-live-dot" />
            <span className="tabular" style={{ fontWeight: 600, fontSize: 13, minWidth: 52 }}>
              {elapsedSec.toFixed(1)}s
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
              WGC · {activeSource?.name ?? '桌面'} · {fps} FPS
              {recordSystemAudio ? ' · 系统音' : ''}
              {recordMic ? ' · 麦克风' : ''}
              {recordWebcam ? ' · 摄像头' : ''}
              {' · Ctrl+Alt+M 标记'}
            </span>
            <button
              className={`chip-btn ${memoVisible ? 'active' : ''}`}
              onClick={() => void handleToggleMemo()}
              title="呼出或隐藏防录屏悬浮提词器"
            >
              提词器
            </button>
            <button className="rec-start-btn" onClick={() => void handleStop()}>
              停止并剪辑
            </button>
          </>
        ) : status === 'saving' ? (
          <div style={{ padding: '0 18px', fontWeight: 500 }}>
            正在混流 WASAPI 音轨并封装 MP4...
          </div>
        ) : (
          <>
            <select
              className="island-select"
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              title="选择 WGC 采集的显示器、窗口或自定义区域"
            >
              {allSources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.kind === 'window' ? `窗口 · ${s.name}` : s.name}
                </option>
              ))}
            </select>

            <button
              className={`chip-btn ${selectedId === 'custom-area' ? 'active' : ''}`}
              onClick={() => void openAreaPicker()}
              title="在桌面上拖拽框选自定义录制区域"
            >
              框选区域
            </button>

            <button
              className={`chip-btn ${recordSystemAudio ? 'active' : ''}`}
              onClick={() => setRecordSystemAudio((v) => !v)}
              title="WASAPI 系统内录"
            >
              系统音
            </button>

            <button
              className={`chip-btn ${recordMic ? 'active' : ''}`}
              onClick={() => setRecordMic((v) => !v)}
              title="录制麦克风人声"
            >
              麦克风
            </button>

            <button
              className={`chip-btn ${recordWebcam ? 'active' : ''}`}
              onClick={() => setRecordWebcam((v) => !v)}
              title="同步录制真实摄像头画中画"
            >
              摄像头
            </button>

            <button
              className={`chip-btn ${memoVisible ? 'active' : ''}`}
              onClick={() => void handleToggleMemo()}
              title="打开独立防录屏悬浮提词器"
            >
              提词器
            </button>

            <button
              className={`chip-btn tabular ${countdownSec > 0 ? 'active' : ''}`}
              onClick={() => setCountdownSec((c) => (c === 0 ? 3 : c === 3 ? 5 : 0))}
              title="录制前倒计时 (0s / 3s / 5s)"
            >
              {countdownSec === 0 ? '即时' : `${countdownSec}s`}
            </button>

            <button
              className={`chip-btn tabular ${fps === 60 ? 'active' : ''}`}
              onClick={() => setFps((f) => (f === 60 ? 30 : 60))}
              title="切换录制帧率 (30 / 60 FPS)"
            >
              {fps} FPS
            </button>

            <button className="rec-start-btn" onClick={() => void handleStart()}>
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
