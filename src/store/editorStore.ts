import { useCallback, useState } from 'react';
import { planAutoZoomClips } from '../core/autoZoomPlanner';
import { createDemoProject } from '../core/demoProject';
import { applyPerformancePreset, patchPerformanceConfig } from '../core/performance';
import {
  getTotalOutputDuration,
  insertFreezeFrameAtOutputTime,
  rippleDeleteSegment,
  splitSegmentAtOutputTime,
  trimSegmentEdge,
} from '../core/timelineMap';
import type {
  BlurSpotlightMask,
  HTMLMotionOverlay,
  PerformanceConfig,
  PerformancePresetId,
  PointerEventRecord,
  ProjectState,
  SceneAppearance,
  ScreenMotionClip,
  SubtitleCue,
  ZoomAnimationClip,
} from '../core/types';

export type LeftTab = 'assets' | 'subtitles' | 'ai';
export type TimelineTool = 'select' | 'cut';

export interface SelectionState {
  kind: 'none' | 'segment' | 'zoom' | 'screen3d' | 'subtitle' | 'motion' | 'mask';
  id: string | null;
}

const PERF_STORAGE_KEY = 'dogsc_win_perf_v1';

function loadInitialPerformance(): PerformanceConfig {
  try {
    const raw = localStorage.getItem(PERF_STORAGE_KEY);
    if (raw) {
      return { ...applyPerformancePreset('balanced'), ...JSON.parse(raw) };
    }
  } catch {
    // ignore storage errors
  }
  return applyPerformancePreset('balanced');
}

export function createEmptyProject(): ProjectState {
  return {
    id: 'empty-workspace',
    name: '未命名工程',
    sourceDuration: 0,
    sourceVideoUrl: null,
    sourceVideoPath: null,
    sourceWebcamUrl: null,
    sourceWebcamPath: null,
    isDemoMode: false,
    segments: [],
    pointerEvents: [],
    zoomClips: [],
    screen3DClips: [],
    subtitles: [],
    htmlMotions: [],
    masks: [],
    markers: [],
    appearance: {
      aspectRatio: '16:9',
      backgroundKind: 'fluid-ocean',
      solidColor: '#1B2838',
      animatedBackground: true,
      padding: 64,
      cornerRadius: 16,
      shadowStrength: 68,
      mockup: 'windows11',
      mockupTitle: 'DogSC Studio',
      cursorStyle: 'system',
      cursorScale: 1.3,
      clickFeedback: true,
      hideIdleCursor: false,
      cameraEnabled: false,
      cameraCorner: 'bottom-right',
      cameraSize: 20,
      cameraShape: 'circle',
      cameraMirror: true,
      audioVolume: 100,
      voiceDucking: false,
      openingTransition: 'gather',
      openingDuration: 0.7,
      subtitleVisible: true,
      subtitleFontSize: 22,
    },
  };
}

let uidSeq = 100;
export function nextUid(prefix: string): string {
  uidSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidSeq}`;
}

export function useEditorStore() {
  const [project, setProject] = useState<ProjectState>(() => createEmptyProject());
  const [undoStack, setUndoStack] = useState<ProjectState[]>([]);
  const [redoStack, setRedoStack] = useState<ProjectState[]>([]);

  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [leftTab, setLeftTab] = useState<LeftTab>('assets');
  const [timelineTool, setTimelineTool] = useState<TimelineTool>('select');
  const [showThumbnails, setShowThumbnails] = useState(true);
  const [showWaveforms, setShowWaveforms] = useState(true);
  const [magneticSnap, setMagneticSnap] = useState(true);
  const [timelineZoom, setTimelineZoom] = useState(46);

  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [selection, setSelection] = useState<SelectionState>({ kind: 'none', id: null });
  const [copiedAppearance, setCopiedAppearance] = useState<SceneAppearance | null>(null);

  const [performanceConfig, setPerformanceConfig] = useState<PerformanceConfig>(loadInitialPerformance);
  const [notice, setNotice] = useState<string | null>(null);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  const commitProject = useCallback((updater: (prev: ProjectState) => ProjectState) => {
    setProject((prev) => {
      const next = updater(prev);
      if (next === prev) return prev;
      setUndoStack((stack) => [...stack.slice(-39), prev]);
      setRedoStack([]);
      return next;
    });
  }, []);

  const undo = useCallback(() => {
    setUndoStack((stack) => {
      if (stack.length === 0) return stack;
      const previous = stack[stack.length - 1];
      setProject((cur) => {
        setRedoStack((r) => [...r.slice(-39), cur]);
        return previous;
      });
      return stack.slice(0, -1);
    });
  }, []);

  const redo = useCallback(() => {
    setRedoStack((stack) => {
      if (stack.length === 0) return stack;
      const next = stack[stack.length - 1];
      setProject((cur) => {
        setUndoStack((u) => [...u.slice(-39), cur]);
        return next;
      });
      return stack.slice(0, -1);
    });
  }, []);

  const updateAppearance = useCallback(
    (patch: Partial<SceneAppearance>) => {
      commitProject((prev) => ({
        ...prev,
        appearance: { ...prev.appearance, ...patch },
      }));
    },
    [commitProject]
  );

  const updatePerformance = useCallback((patch: Partial<PerformanceConfig>) => {
    setPerformanceConfig((prev) => {
      const next = patchPerformanceConfig(prev, patch);
      try {
        localStorage.setItem(PERF_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const selectPerformancePreset = useCallback(
    (preset: Exclude<PerformancePresetId, 'custom'>) => {
      const next = applyPerformancePreset(preset);
      setPerformanceConfig(next);
      try {
        localStorage.setItem(PERF_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      const names = { eco: '轻载节能', balanced: '均衡模式', max: '全速原画' };
      flashNotice(`已切换性能档位：${names[preset]}`);
    },
    [flashNotice]
  );

  const loadDemoProject = useCallback(() => {
    const demo = createDemoProject();
    setProject(demo);
    setCurrentTime(6.6);
    setIsPlaying(false);
    setSelection({ kind: 'none', id: null });
    flashNotice('已加载示例工程');
  }, [flashNotice]);

  const splitAtPlayhead = useCallback(() => {
    commitProject((prev) => ({
      ...prev,
      segments: splitSegmentAtOutputTime(prev.segments, currentTime, () => nextUid('seg')),
    }));
    flashNotice('已在播放头处分割片段');
  }, [commitProject, currentTime, flashNotice]);

  const deleteSelectedSegment = useCallback(() => {
    if (selection.kind !== 'segment' || !selection.id) return;
    commitProject((prev) => {
      if (prev.segments.length <= 1) return prev;
      return {
        ...prev,
        segments: rippleDeleteSegment(prev.segments, selection.id!),
      };
    });
    setSelection({ kind: 'none', id: null });
    flashNotice('已波纹删剪选中片段');
  }, [commitProject, selection, flashNotice]);

  const setSegmentSpeed = useCallback(
    (segmentId: string, rate: number) => {
      commitProject((prev) => ({
        ...prev,
        segments: prev.segments.map((s) =>
          s.id === segmentId ? { ...s, playbackRate: rate } : s
        ),
      }));
    },
    [commitProject]
  );

  const insertFreezeFrame = useCallback(() => {
    commitProject((prev) => ({
      ...prev,
      segments: insertFreezeFrameAtOutputTime(prev.segments, currentTime, 2.0, () => nextUid('frz')),
    }));
    flashNotice('已插入 2.0 秒定格帧');
  }, [commitProject, currentTime, flashNotice]);

  const trimSegment = useCallback(
    (segmentId: string, edge: 'start' | 'end', deltaSec: number) => {
      commitProject((prev) => ({
        ...prev,
        segments: trimSegmentEdge(prev.segments, segmentId, edge, deltaSec, prev.sourceDuration),
      }));
    },
    [commitProject]
  );

  const regenerateAutoZoom = useCallback(
    (scale = 1.55) => {
      commitProject((prev) => ({
        ...prev,
        zoomClips: planAutoZoomClips(prev.segments, prev.pointerEvents, {
          zoomScale: scale,
          easing: 'spring',
          transitionDuration: 0.7,
        }),
      }));
      flashNotice('已按点击轨迹重新规划自动运镜');
    },
    [commitProject, flashNotice]
  );

  const addManualZoomAtPlayhead = useCallback(() => {
    const id = nextUid('zoom');
    const total = getTotalOutputDuration(project.segments);
    if (total <= 0) return;
    const clip: ZoomAnimationClip = {
      id,
      startTime: Number(Math.max(0, currentTime).toFixed(2)),
      endTime: Number(Math.min(total, currentTime + 2.8).toFixed(2)),
      scale: 1.65,
      focus: { x: 0.5, y: 0.5 },
      origin: 'manual',
      paceMode: 'hold',
      easing: 'spring',
      enterDuration: 0.65,
      exitDuration: 0.65,
    };
    commitProject((prev) => ({ ...prev, zoomClips: [...prev.zoomClips, clip] }));
    setSelection({ kind: 'zoom', id });
    flashNotice('已添加手动缩放段');
  }, [commitProject, currentTime, project.segments, flashNotice]);

  const addScreen3DAtPlayhead = useCallback(() => {
    const id = nextUid('3d');
    const clip: ScreenMotionClip = {
      id,
      startTime: Number(Math.max(0, currentTime).toFixed(2)),
      duration: 3.6,
      leadInDuration: 0.7,
      returnDuration: 0.7,
      easing: 'spring',
      target: {
        position: { x: 0.5, y: 0.5 },
        scale: 1.06,
        rotationX: 6,
        rotationY: -12,
        rotationZ: -1.5,
        perspective: 0.65,
      },
      origin: 'automatic',
      dynamicTilt: true,
      paceMode: 'hold',
    };
    commitProject((prev) => ({ ...prev, screen3DClips: [...prev.screen3DClips, clip] }));
    setSelection({ kind: 'screen3d', id });
    flashNotice('已添加 3D 运镜段');
  }, [commitProject, currentTime, flashNotice]);

  const addHtmlMotion = useCallback(
    (templateId: HTMLMotionOverlay['templateId']) => {
      const id = nextUid('motion');
      const total = Math.max(4, getTotalOutputDuration(project.segments));
      const templates: Record<
        HTMLMotionOverlay['templateId'],
        Omit<HTMLMotionOverlay, 'id' | 'startTime' | 'endTime'>
      > = {
        'step-badge': {
          name: '步骤角标',
          templateId: 'step-badge',
          x: 24,
          y: 78,
          scale: 100,
          opacity: 100,
          rotation: 0,
          badgeText: '01',
          titleText: '原生 HTML 动效',
          subtitleText: '直接在画布上点击文字即可修改。',
          textColor: '#1C1C1B',
          accentColor: '#C4633F',
          bgColor: '#FAFAF9',
        },
        'callout-pill': {
          name: '重点提示条',
          templateId: 'callout-pill',
          x: 50,
          y: 16,
          scale: 100,
          opacity: 100,
          rotation: 0,
          badgeText: 'TIP',
          titleText: '点击即可编辑提示文案',
          subtitleText: '',
          textColor: '#FFFFFF',
          accentColor: '#C4633F',
          bgColor: '#1C1C1B',
        },
        'lower-third': {
          name: '底部名片条',
          templateId: 'lower-third',
          x: 26,
          y: 82,
          scale: 100,
          opacity: 100,
          rotation: 0,
          badgeText: 'WIN11',
          titleText: 'DogSC Studio',
          subtitleText: 'Windows 11 原生录屏与剪辑',
          textColor: '#1C1C1B',
          accentColor: '#C4633F',
          bgColor: '#FFFFFF',
        },
        'key-shortcut': {
          name: '按键胶囊',
          templateId: 'key-shortcut',
          x: 78,
          y: 80,
          scale: 100,
          opacity: 100,
          rotation: 0,
          badgeText: 'CTRL + K',
          titleText: '唤出 AI 助手',
          subtitleText: '支持一步撤销',
          textColor: '#1C1C1B',
          accentColor: '#C4633F',
          bgColor: '#FAFAF9',
        },
      };
      const base = templates[templateId];
      const item: HTMLMotionOverlay = {
        ...base,
        id,
        startTime: Number(Math.max(0, currentTime).toFixed(2)),
        endTime: Number(Math.min(total, currentTime + 4.0).toFixed(2)),
      };
      commitProject((prev) => ({ ...prev, htmlMotions: [...prev.htmlMotions, item] }));
      setSelection({ kind: 'motion', id });
      flashNotice(`已添加动效「${item.name}」`);
    },
    [commitProject, currentTime, project.segments, flashNotice]
  );

  const updateHtmlMotion = useCallback(
    (id: string, patch: Partial<HTMLMotionOverlay>) => {
      commitProject((prev) => ({
        ...prev,
        htmlMotions: prev.htmlMotions.map((m) => (m.id === id ? { ...m, ...patch } : m)),
      }));
    },
    [commitProject]
  );

  const addMask = useCallback(
    (mode: 'blur' | 'spotlight') => {
      const id = nextUid('mask');
      const total = Math.max(4, getTotalOutputDuration(project.segments));
      const mask: BlurSpotlightMask = {
        id,
        mode,
        startTime: Number(Math.max(0, currentTime).toFixed(2)),
        endTime: Number(Math.min(total, currentTime + 3.5).toFixed(2)),
        x: 0.32,
        y: 0.32,
        width: 0.36,
        height: 0.28,
        strength: 75,
        cornerRadius: 12,
      };
      commitProject((prev) => ({ ...prev, masks: [...prev.masks, mask] }));
      setSelection({ kind: 'mask', id });
      flashNotice(mode === 'blur' ? '已添加局部柔化遮罩' : '已添加聚光突出区域');
    },
    [commitProject, currentTime, project.segments, flashNotice]
  );

  const loadImportedMedia = useCallback(
    (
      name: string,
      videoUrl: string,
      duration: number,
      pointerEvents: PointerEventRecord[] = [],
      videoPath: string | null = null,
      webcamUrl: string | null = null,
      webcamPath: string | null = null
    ) => {
      const safeDur = Math.max(0.5, duration);
      const segs = [
        {
          id: nextUid('seg'),
          sourceId: 'primary',
          label: '第 1 段',
          sourceStart: 0,
          sourceDuration: safeDur,
          playbackRate: 1,
        },
      ];
      const zooms =
        pointerEvents.length > 0
          ? planAutoZoomClips(segs, pointerEvents, { zoomScale: 1.55, easing: 'spring' })
          : [];
      commitProject((prev) => ({
        ...prev,
        id: nextUid('proj'),
        name,
        sourceDuration: safeDur,
        sourceVideoUrl: videoUrl,
        sourceVideoPath: videoPath,
        sourceWebcamUrl: webcamUrl,
        sourceWebcamPath: webcamPath,
        isDemoMode: false,
        appearance: {
          ...prev.appearance,
          cameraEnabled: Boolean(webcamUrl),
        },
        segments: segs,
        pointerEvents,
        zoomClips: zooms,
        screen3DClips: [],
        masks: [],
        markers: [],
      }));
      setCurrentTime(0);
      setIsPlaying(false);
      setSelection({ kind: 'none', id: null });
      flashNotice(
        zooms.length > 0
          ? `已载入「${name}」，自动规划 ${zooms.length} 处运镜`
          : `已载入素材「${name}」`
      );
    },
    [commitProject, flashNotice]
  );

  const replaceSubtitles = useCallback(
    (cues: SubtitleCue[]) => {
      commitProject((prev) => ({ ...prev, subtitles: cues }));
    },
    [commitProject]
  );

  const updateZoomClip = useCallback(
    (id: string, patch: Partial<ZoomAnimationClip>) => {
      commitProject((prev) => ({
        ...prev,
        zoomClips: prev.zoomClips.map((z) => (z.id === id ? { ...z, ...patch } : z)),
      }));
    },
    [commitProject]
  );

  const updateScreen3DClip = useCallback(
    (id: string, patch: Partial<ScreenMotionClip>) => {
      commitProject((prev) => ({
        ...prev,
        screen3DClips: prev.screen3DClips.map((c) => (c.id === id ? { ...c, ...patch } : c)),
      }));
    },
    [commitProject]
  );

  const deleteSelectedItem = useCallback(() => {
    if (selection.kind === 'none' || !selection.id) return;
    const { kind, id } = selection;
    if (kind === 'segment') {
      deleteSelectedSegment();
      return;
    }
    commitProject((prev) => ({
      ...prev,
      zoomClips: kind === 'zoom' ? prev.zoomClips.filter((x) => x.id !== id) : prev.zoomClips,
      screen3DClips:
        kind === 'screen3d' ? prev.screen3DClips.filter((x) => x.id !== id) : prev.screen3DClips,
      subtitles: kind === 'subtitle' ? prev.subtitles.filter((x) => x.id !== id) : prev.subtitles,
      htmlMotions: kind === 'motion' ? prev.htmlMotions.filter((x) => x.id !== id) : prev.htmlMotions,
      masks: kind === 'mask' ? prev.masks.filter((x) => x.id !== id) : prev.masks,
    }));
    setSelection({ kind: 'none', id: null });
  }, [selection, deleteSelectedSegment, commitProject]);

  return {
    project,
    setProject,
    commitProject,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    undo,
    redo,
    theme,
    setTheme,
    leftTab,
    setLeftTab,
    timelineTool,
    setTimelineTool,
    showThumbnails,
    setShowThumbnails,
    showWaveforms,
    setShowWaveforms,
    magneticSnap,
    setMagneticSnap,
    timelineZoom,
    setTimelineZoom,
    currentTime,
    setCurrentTime,
    isPlaying,
    setIsPlaying,
    selection,
    setSelection,
    copiedAppearance,
    setCopiedAppearance,
    performanceConfig,
    updatePerformance,
    selectPerformancePreset,
    notice,
    flashNotice,
    updateAppearance,
    loadDemoProject,
    splitAtPlayhead,
    deleteSelectedSegment,
    setSegmentSpeed,
    insertFreezeFrame,
    trimSegment,
    regenerateAutoZoom,
    addManualZoomAtPlayhead,
    addScreen3DAtPlayhead,
    addHtmlMotion,
    updateHtmlMotion,
    addMask,
    loadImportedMedia,
    replaceSubtitles,
    updateZoomClip,
    updateScreen3DClip,
    deleteSelectedItem,
  };
}

export type EditorStore = ReturnType<typeof useEditorStore>;
