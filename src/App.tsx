import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyNativePerformancePolicy,
  convertLocalVideoSrc,
  isTauriEnvironment,
  pollSystemResources,
  type FinishedRecordingPayload,
} from './bridge/nativeBridge';
import { ExportModal } from './components/ExportModal';
import { LeftSidebar } from './components/LeftSidebar';
import { PerformanceModal } from './components/PerformanceModal';
import { PreviewStage } from './components/PreviewStage';
import { RightInspector } from './components/RightInspector';
import { TimelinePanel } from './components/TimelinePanel';
import { TopBar } from './components/TopBar';
import type { SystemResourceStats } from './core/types';
import { useEditorStore } from './store/editorStore';

export const App: React.FC = () => {
  const store = useEditorStore();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [showPerformance, setShowPerformance] = useState(false);
  const [showExport, setShowExport] = useState(false);

  const [previewFps, setPreviewFps] = useState(30);
  const [isThrottled, setIsThrottled] = useState(false);
  const [resourceStats, setResourceStats] = useState<SystemResourceStats>({
    cpuUsagePercent: 2.1,
    memoryUsedMb: 112,
    memoryTotalMb: 16384,
    previewFps: 0,
    droppedFrames: 0,
    activeEncoder: 'NVENC / Auto',
    isIdleThrottled: true,
    isNativeTauri: isTauriEnvironment(),
  });

  // Sync theme & reduced-motion attributes to document root
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', store.theme);
    document.documentElement.setAttribute(
      'data-reduce-motion',
      String(store.performanceConfig.reduceUiMotion)
    );
  }, [store.theme, store.performanceConfig.reduceUiMotion]);

  // Apply native Windows process priority & thread cap whenever performanceConfig changes
  useEffect(() => {
    void applyNativePerformancePolicy(store.performanceConfig);
  }, [store.performanceConfig]);

  // Listen for finished native recordings emitted from the independent desktop FloatingRecorderApp window
  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let unlisten: (() => void) | null = null;

    import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<FinishedRecordingPayload>('load-recording', async (event) => {
          const payload = event.payload;
          if (!payload || !payload.videoPath) return;
          const videoUrl = await convertLocalVideoSrc(payload.videoPath);
          const probe = document.createElement('video');
          probe.preload = 'metadata';
          probe.src = videoUrl;
          probe.onloadedmetadata = () => {
            const dur =
              Number.isFinite(probe.duration) && probe.duration > 0
                ? probe.duration
                : Math.max(0.5, payload.duration);
            store.loadImportedMedia(
              payload.name,
              videoUrl,
              dur,
              payload.pointerEvents ?? [],
              payload.videoPath
            );
          };
          probe.onerror = () => {
            store.loadImportedMedia(
              payload.name,
              videoUrl,
              Math.max(0.5, payload.duration),
              payload.pointerEvents ?? [],
              payload.videoPath
            );
          };
        })
      )
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {
        // Ignore outside Tauri runtime
      });

    return () => {
      if (unlisten) unlisten();
    };
  }, [store.loadImportedMedia]);

  // Poll system CPU/RAM every 1.5s when performance modal or resource HUD is visible
  useEffect(() => {
    if (!showPerformance && !store.performanceConfig.showResourceOverlay) return;
    let active = true;
    const poll = async () => {
      const next = await pollSystemResources(
        previewFps,
        0,
        isThrottled,
        store.performanceConfig.encoder
      );
      if (active) setResourceStats(next);
    };
    void poll();
    const timer = window.setInterval(poll, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [
    showPerformance,
    store.performanceConfig.showResourceOverlay,
    store.performanceConfig.encoder,
    previewFps,
    isThrottled,
  ]);

  const handleFpsSample = useCallback((fps: number, throttled: boolean) => {
    setPreviewFps(fps);
    setIsThrottled(throttled);
  }, []);

  // Global keyboard shortcuts matching DogSC ergonomic workflow
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isEditing =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        (e.target as HTMLElement | null)?.isContentEditable;
      if (isEditing) return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (store.project.segments.length > 0) {
          store.setIsPlaying((p) => !p);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        store.splitAtPlayhead();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        store.setLeftTab('ai');
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (store.selection.kind !== 'none') {
          e.preventDefault();
          store.deleteSelectedItem();
        }
      } else if (e.key.toLowerCase() === 'v') {
        store.setTimelineTool('select');
      } else if (e.key.toLowerCase() === 'c') {
        store.setTimelineTool('cut');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [store]);

  return (
    <div className="app-shell">
      <TopBar
        store={store}
        onOpenPerformance={() => setShowPerformance(true)}
        onOpenExport={() => setShowExport(true)}
      />

      <main className="workspace-body">
        <LeftSidebar store={store} />
        <PreviewStage
          store={store}
          videoRef={videoRef}
          resourceStats={resourceStats}
          onFpsSample={handleFpsSample}
        />
        <RightInspector store={store} />
      </main>

      <TimelinePanel store={store} />

      {showPerformance && (
        <PerformanceModal
          store={store}
          stats={resourceStats}
          onClose={() => setShowPerformance(false)}
        />
      )}

      {showExport && (
        <ExportModal
          store={store}
          videoRef={videoRef}
          onClose={() => setShowExport(false)}
        />
      )}

      {store.notice && <div className="toast-notice">{store.notice}</div>}
    </div>
  );
};
export default App;
