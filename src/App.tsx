import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyNativePerformancePolicy,
  convertLocalVideoSrc,
  isTauriEnvironment,
  loadProjectFile,
  loadRecordingMarkers,
  pollSystemResources,
  saveProjectFile,
  type FinishedRecordingPayload,
} from './bridge/nativeBridge';
import { ExportModal } from './components/ExportModal';
import { LeftSidebar } from './components/LeftSidebar';
import { PerformanceModal } from './components/PerformanceModal';
import { PreviewStage } from './components/PreviewStage';
import { RightInspector } from './components/RightInspector';
import { ShortcutModal } from './components/ShortcutModal';
import { TimelinePanel } from './components/TimelinePanel';
import { TopBar } from './components/TopBar';
import { serializeProjectForDisk } from './core/projectPersistence';
import { getTotalOutputDuration } from './core/timelineMap';
import type {
  AspectRatioPreset,
  BackgroundStyleKind,
  HTMLMotionOverlay,
  SystemResourceStats,
} from './core/types';
import { useEditorStore } from './store/editorStore';

interface McpToolEventPayload {
  tool: string;
  arguments: Record<string, unknown>;
}

export const App: React.FC = () => {
  const store = useEditorStore();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const wallpaperVideoRef = useRef<HTMLVideoElement | null>(null);
  const wallpaperImageRef = useRef<HTMLImageElement | null>(null);

  const [showPerformance, setShowPerformance] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);

  // Resizable workspace panes (persisted in localStorage)
  const [leftWidth, setLeftWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('dogsc_layout_left_w'));
    return Number.isFinite(saved) && saved >= 220 && saved <= 560 ? saved : 280;
  });
  const [rightWidth, setRightWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('dogsc_layout_right_w'));
    return Number.isFinite(saved) && saved >= 230 && saved <= 460 ? saved : 292;
  });
  const [timelineHeight, setTimelineHeight] = useState<number>(() => {
    const saved = Number(localStorage.getItem('dogsc_layout_tl_h'));
    return Number.isFinite(saved) && saved >= 160 && saved <= 440 ? saved : 236;
  });
  const resizeDragRef = useRef<{
    pane: 'left' | 'right' | 'timeline';
    startPos: number;
    startSize: number;
  } | null>(null);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const drag = resizeDragRef.current;
      if (!drag) return;
      if (drag.pane === 'left') {
        const next = Math.round(Math.max(220, Math.min(560, drag.startSize + (e.clientX - drag.startPos))));
        setLeftWidth(next);
        localStorage.setItem('dogsc_layout_left_w', String(next));
      } else if (drag.pane === 'right') {
        const next = Math.round(Math.max(230, Math.min(460, drag.startSize - (e.clientX - drag.startPos))));
        setRightWidth(next);
        localStorage.setItem('dogsc_layout_right_w', String(next));
      } else if (drag.pane === 'timeline') {
        const next = Math.round(Math.max(160, Math.min(440, drag.startSize - (e.clientY - drag.startPos))));
        setTimelineHeight(next);
        localStorage.setItem('dogsc_layout_tl_h', String(next));
      }
    };
    const onUp = () => {
      if (resizeDragRef.current) {
        resizeDragRef.current = null;
        document.body.style.cursor = '';
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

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

  // Debounced auto-save to sidecar .dogscproj.json whenever a real recorded project changes
  useEffect(() => {
    const videoPath = store.project.sourceVideoPath;
    if (!isTauriEnvironment() || !videoPath || store.project.segments.length === 0) return;

    const timer = window.setTimeout(() => {
      const json = serializeProjectForDisk(store.project);
      void saveProjectFile(videoPath, json);
    }, 1200);

    return () => window.clearTimeout(timer);
  }, [store.project]);

  // Listen for finished native recordings emitted from FloatingRecorderApp
  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let unlisten: (() => void) | null = null;

    import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<FinishedRecordingPayload>('load-recording', async (event) => {
          const payload = event.payload;
          if (!payload || !payload.videoPath) return;
          const [videoUrl, webcamUrl, diskMarkers, savedJson] = await Promise.all([
            convertLocalVideoSrc(payload.videoPath),
            payload.webcamPath ? convertLocalVideoSrc(payload.webcamPath) : Promise.resolve(null),
            payload.markers && payload.markers.length > 0
              ? Promise.resolve(payload.markers)
              : loadRecordingMarkers(payload.videoPath),
            loadProjectFile(payload.videoPath),
          ]);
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
              payload.videoPath,
              webcamUrl,
              payload.webcamPath ?? null,
              diskMarkers,
              savedJson
            );
          };
          probe.onerror = () => {
            store.loadImportedMedia(
              payload.name,
              videoUrl,
              Math.max(0.5, payload.duration),
              payload.pointerEvents ?? [],
              payload.videoPath,
              webcamUrl,
              payload.webcamPath ?? null,
              diskMarkers,
              savedJson
            );
          };
        })
      )
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, [store.loadImportedMedia]);

  // Listen for real tool calls from the local loopback MCP JSON-RPC server (127.0.0.1:41739)
  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let unlisten: (() => void) | null = null;

    import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<McpToolEventPayload>('mcp-tool-call', (event) => {
          const { tool, arguments: args = {} } = event.payload || {};
          if (tool === 'split_at_playhead') {
            store.splitAtPlayhead();
          } else if (tool === 'regenerate_auto_zoom') {
            store.regenerateAutoZoom(typeof args.scale === 'number' ? args.scale : 1.55);
          } else if (tool === 'add_screen_3d') {
            store.addScreen3DAtPlayhead();
          } else if (tool === 'add_html_motion') {
            const tpl = (args.templateId as HTMLMotionOverlay['templateId']) || 'step-badge';
            store.addHtmlMotion(tpl);
          } else if (tool === 'update_appearance') {
            const patch: Record<string, unknown> = {};
            if (typeof args.aspectRatio === 'string') {
              patch.aspectRatio = args.aspectRatio as AspectRatioPreset;
            }
            if (typeof args.backgroundKind === 'string') {
              patch.backgroundKind = args.backgroundKind as BackgroundStyleKind;
            }
            if (typeof args.padding === 'number') patch.padding = args.padding;
            if (typeof args.cornerRadius === 'number') patch.cornerRadius = args.cornerRadius;
            store.updateAppearance(patch);
          } else if (tool === 'set_performance_preset') {
            const preset =
              args.preset === 'eco' || args.preset === 'max' ? args.preset : 'balanced';
            store.selectPerformancePreset(preset);
          }
        })
      )
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, [store]);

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
      if (e.key === 'Escape') {
        if (showShortcuts) setShowShortcuts(false);
        else if (showPerformance) setShowPerformance(false);
        else if (showExport) setShowExport(false);
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName;
      const isEditing =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        (e.target as HTMLElement | null)?.isContentEditable;
      if (isEditing) return;

      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === '/') {
        e.preventDefault();
        setShowShortcuts((s) => !s);
      } else if (mod && e.altKey && key === 'm') {
        e.preventDefault();
        if (store.project.segments.length > 0) {
          store.addMarkerAtPlayhead();
        }
      } else if (mod && e.shiftKey && key === 'c') {
        e.preventDefault();
        store.copyAppearance();
      } else if (mod && e.shiftKey && key === 'v') {
        e.preventDefault();
        store.pasteAppearance();
      } else if (mod && key === 'c') {
        e.preventDefault();
        store.copySelectedItem();
      } else if (mod && key === 'v') {
        e.preventDefault();
        store.pasteCopiedItem();
      } else if (e.code === 'Space') {
        e.preventDefault();
        if (store.project.segments.length > 0) {
          store.setIsPlaying((p) => !p);
        }
      } else if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
      } else if (mod && key === 'b') {
        e.preventDefault();
        store.splitAtPlayhead();
      } else if (mod && key === 'k') {
        e.preventDefault();
        store.setLeftTab('ai');
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (store.project.segments.length > 0) {
          e.preventDefault();
          const step = e.shiftKey ? 0.1 : 1.0;
          const total = getTotalOutputDuration(store.project.segments);
          const dir = e.key === 'ArrowRight' ? 1 : -1;
          store.setCurrentTime((t) =>
            Number(Math.max(0, Math.min(total, t + dir * step)).toFixed(2))
          );
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (store.selection.kind !== 'none') {
          e.preventDefault();
          store.deleteSelectedItem();
        }
      } else if (!mod && key === 'v') {
        store.setTimelineTool('select');
      } else if (!mod && key === 'c') {
        store.setTimelineTool('cut');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [store, showShortcuts, showPerformance, showExport]);

  return (
    <div
      className="app-shell"
      style={{ gridTemplateRows: `46px minmax(0, 1fr) 5px ${timelineHeight}px` }}
    >
      <TopBar
        store={store}
        onOpenPerformance={() => setShowPerformance(true)}
        onOpenExport={() => setShowExport(true)}
        onOpenShortcuts={() => setShowShortcuts(true)}
      />

      <main
        className="workspace-body"
        style={{
          gridTemplateColumns: `${leftWidth}px 5px minmax(260px, 1fr) 5px ${rightWidth}px`,
        }}
      >
        <LeftSidebar store={store} />
        <div
          className="pane-splitter-v"
          title="拖拽调节左侧栏与视频预览区域宽度（双击恢复默认）"
          onMouseDown={(e) => {
            e.preventDefault();
            resizeDragRef.current = { pane: 'left', startPos: e.clientX, startSize: leftWidth };
            document.body.style.cursor = 'col-resize';
          }}
          onDoubleClick={() => {
            setLeftWidth(280);
            localStorage.setItem('dogsc_layout_left_w', '280');
          }}
        />
        <PreviewStage
          store={store}
          videoRef={videoRef}
          cameraVideoRef={cameraVideoRef}
          wallpaperVideoRef={wallpaperVideoRef}
          wallpaperImageRef={wallpaperImageRef}
          resourceStats={resourceStats}
          onFpsSample={handleFpsSample}
        />
        <div
          className="pane-splitter-v"
          title="拖拽调节右侧检查器与视频预览区域宽度（双击恢复默认）"
          onMouseDown={(e) => {
            e.preventDefault();
            resizeDragRef.current = { pane: 'right', startPos: e.clientX, startSize: rightWidth };
            document.body.style.cursor = 'col-resize';
          }}
          onDoubleClick={() => {
            setRightWidth(292);
            localStorage.setItem('dogsc_layout_right_w', '292');
          }}
        />
        <RightInspector store={store} />
      </main>

      <div
        className="pane-splitter-h"
        title="拖拽调节时间轴与视频预览区域高度（双击恢复默认）"
        onMouseDown={(e) => {
          e.preventDefault();
          resizeDragRef.current = {
            pane: 'timeline',
            startPos: e.clientY,
            startSize: timelineHeight,
          };
          document.body.style.cursor = 'row-resize';
        }}
        onDoubleClick={() => {
          setTimelineHeight(236);
          localStorage.setItem('dogsc_layout_tl_h', '236');
        }}
      />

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
          cameraVideoRef={cameraVideoRef}
          wallpaperVideoRef={wallpaperVideoRef}
          wallpaperImageRef={wallpaperImageRef}
          onClose={() => setShowExport(false)}
        />
      )}

      {showShortcuts && <ShortcutModal onClose={() => setShowShortcuts(false)} />}

      {store.notice && <div className="toast-notice">{store.notice}</div>}
    </div>
  );
};
export default App;
