import { useCallback, useRef, useState } from 'react';
import { planAutoZoomClips } from '../core/autoZoomPlanner';
import { createDemoProject } from '../core/demoProject';
import { applyPerformancePreset, patchPerformanceConfig } from '../core/performance';
import { deserializeProjectFromDisk } from '../core/projectPersistence';
import { removeSilencesFromSegments } from '../core/silenceCut';
import {
  getTotalOutputDuration,
  insertFreezeFrameAtOutputTime,
  mapOutputTimeToSource,
  rippleDeleteSegment,
  splitSegmentAtOutputTime,
  trimSegmentEdge,
} from '../core/timelineMap';
import type {
  BlurSpotlightMask,
  ClipGroup,
  ClipGroupMember,
  GroupableClipKind,
  HTMLMotionOverlay,
  PerformanceConfig,
  PerformancePresetId,
  PointerEventRecord,
  ProjectState,
  RecordingMarker,
  RecordingSegment,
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

type CopiedClipPayload =
  | { kind: 'segment'; data: RecordingSegment }
  | { kind: 'zoom'; data: ZoomAnimationClip }
  | { kind: 'screen3d'; data: ScreenMotionClip }
  | { kind: 'subtitle'; data: SubtitleCue }
  | { kind: 'motion'; data: HTMLMotionOverlay }
  | { kind: 'mask'; data: BlurSpotlightMask };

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
    clipGroups: [],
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
      cameraBeautyEnabled: false,
      cameraSkinSmooth: 45,
      cameraBrightness: 6,
      cameraWarmth: 8,
      cameraPortraitZoom: 1.0,
      cameraPortraitOffsetY: 0,
      wallpaperUrl: null,
      wallpaperBlur: 0,
      wallpaperOpacity: 100,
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
  const projectRef = useRef<ProjectState>(project);
  projectRef.current = project;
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
  const [multiSelection, setMultiSelection] = useState<ClipGroupMember[]>([]);
  const [copiedAppearance, setCopiedAppearance] = useState<SceneAppearance | null>(null);
  const [copiedClip, setCopiedClip] = useState<CopiedClipPayload | null>(null);

  const [performanceConfig, setPerformanceConfig] =
    useState<PerformanceConfig>(loadInitialPerformance);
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
      projectRef.current = next;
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

  const copyAppearance = useCallback(() => {
    setCopiedAppearance({ ...project.appearance });
    flashNotice('已复制当前画布外观样式');
  }, [project.appearance, flashNotice]);

  const pasteAppearance = useCallback(() => {
    if (!copiedAppearance) {
      flashNotice('剪贴板中暂无外观样式（先按 Ctrl+Shift+C 复制）');
      return;
    }
    commitProject((prev) => ({
      ...prev,
      appearance: { ...copiedAppearance },
    }));
    flashNotice('已粘贴外观样式');
  }, [copiedAppearance, commitProject, flashNotice]);

  const copySelectedItem = useCallback(() => {
    if (selection.kind === 'none' || !selection.id) {
      flashNotice('请先选中一个片段、运镜、动效或字幕');
      return;
    }
    const { kind, id } = selection;
    if (kind === 'segment') {
      const item = project.segments.find((x) => x.id === id);
      if (item) {
        setCopiedClip({ kind: 'segment', data: { ...item } });
        flashNotice(`已复制主轨道片段「${item.label}」`);
      }
    } else if (kind === 'zoom') {
      const item = project.zoomClips.find((x) => x.id === id);
      if (item) {
        setCopiedClip({ kind: 'zoom', data: { ...item, focus: { ...item.focus } } });
        flashNotice('已复制缩放运镜段');
      }
    } else if (kind === 'screen3d') {
      const item = project.screen3DClips.find((x) => x.id === id);
      if (item) {
        setCopiedClip({
          kind: 'screen3d',
          data: { ...item, target: { ...item.target, position: { ...item.target.position } } },
        });
        flashNotice('已复制 3D 运镜段');
      }
    } else if (kind === 'motion') {
      const item = project.htmlMotions.find((x) => x.id === id);
      if (item) {
        setCopiedClip({ kind: 'motion', data: { ...item } });
        flashNotice(`已复制动效「${item.name}」`);
      }
    } else if (kind === 'subtitle') {
      const item = project.subtitles.find((x) => x.id === id);
      if (item) {
        setCopiedClip({ kind: 'subtitle', data: { ...item } });
        flashNotice('已复制字幕条');
      }
    } else if (kind === 'mask') {
      const item = project.masks.find((x) => x.id === id);
      if (item) {
        setCopiedClip({ kind: 'mask', data: { ...item } });
        flashNotice('已复制遮罩区域');
      }
    }
  }, [selection, project, flashNotice]);

  const pasteCopiedItem = useCallback(() => {
    if (!copiedClip) {
      flashNotice('剪贴板为空，请先按 Ctrl+C 复制片段');
      return;
    }
    const total = Math.max(1, getTotalOutputDuration(project.segments));

    if (copiedClip.kind === 'segment') {
      const clone: RecordingSegment = {
        ...copiedClip.data,
        id: nextUid('seg'),
        label: `${copiedClip.data.label} 副本`,
      };
      commitProject((prev) => ({
        ...prev,
        segments: [...prev.segments, clone],
      }));
      setSelection({ kind: 'segment', id: clone.id });
      flashNotice('已粘贴主轨道片段到末尾');
    } else if (copiedClip.kind === 'zoom') {
      const dur = Math.max(0.5, copiedClip.data.endTime - copiedClip.data.startTime);
      const start = Number(Math.max(0, Math.min(total - 0.3, currentTime)).toFixed(2));
      const clone: ZoomAnimationClip = {
        ...copiedClip.data,
        id: nextUid('zoom'),
        startTime: start,
        endTime: Number(Math.min(total, start + dur).toFixed(2)),
        focus: { ...copiedClip.data.focus },
      };
      commitProject((prev) => ({ ...prev, zoomClips: [...prev.zoomClips, clone] }));
      setSelection({ kind: 'zoom', id: clone.id });
      flashNotice('已在播放头处粘贴缩放段');
    } else if (copiedClip.kind === 'screen3d') {
      const clone: ScreenMotionClip = {
        ...copiedClip.data,
        id: nextUid('3d'),
        startTime: Number(Math.max(0, currentTime).toFixed(2)),
        target: {
          ...copiedClip.data.target,
          position: { ...copiedClip.data.target.position },
        },
      };
      commitProject((prev) => ({ ...prev, screen3DClips: [...prev.screen3DClips, clone] }));
      setSelection({ kind: 'screen3d', id: clone.id });
      flashNotice('已在播放头处粘贴 3D 运镜段');
    } else if (copiedClip.kind === 'motion') {
      const dur = Math.max(0.6, copiedClip.data.endTime - copiedClip.data.startTime);
      const start = Number(Math.max(0, currentTime).toFixed(2));
      const clone: HTMLMotionOverlay = {
        ...copiedClip.data,
        id: nextUid('motion'),
        startTime: start,
        endTime: Number(Math.min(total, start + dur).toFixed(2)),
        x: Math.min(90, copiedClip.data.x + 3),
        y: Math.min(90, copiedClip.data.y + 3),
      };
      commitProject((prev) => ({ ...prev, htmlMotions: [...prev.htmlMotions, clone] }));
      setSelection({ kind: 'motion', id: clone.id });
      flashNotice('已在播放头处粘贴 HTML 动效');
    } else if (copiedClip.kind === 'subtitle') {
      const dur = Math.max(0.5, copiedClip.data.endTime - copiedClip.data.startTime);
      const start = Number(Math.max(0, currentTime).toFixed(2));
      const clone: SubtitleCue = {
        ...copiedClip.data,
        id: nextUid('sub'),
        startTime: start,
        endTime: Number(Math.min(total, start + dur).toFixed(2)),
      };
      commitProject((prev) => ({ ...prev, subtitles: [...prev.subtitles, clone] }));
      setSelection({ kind: 'subtitle', id: clone.id });
      flashNotice('已在播放头处粘贴字幕条');
    } else if (copiedClip.kind === 'mask') {
      const dur = Math.max(0.5, copiedClip.data.endTime - copiedClip.data.startTime);
      const start = Number(Math.max(0, currentTime).toFixed(2));
      const clone: BlurSpotlightMask = {
        ...copiedClip.data,
        id: nextUid('mask'),
        startTime: start,
        endTime: Number(Math.min(total, start + dur).toFixed(2)),
        x: Math.min(0.8, copiedClip.data.x + 0.04),
        y: Math.min(0.8, copiedClip.data.y + 0.04),
      };
      commitProject((prev) => ({ ...prev, masks: [...prev.masks, clone] }));
      setSelection({ kind: 'mask', id: clone.id });
      flashNotice('已在播放头处粘贴遮罩区域');
    }
  }, [copiedClip, currentTime, project.segments, commitProject, flashNotice]);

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
    flashNotice('已添加手动缩放段（按住 Alt 点击画布可设定焦点）');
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
          subtitleText: '拖拽卡片可移动位置，点击文字可直接修改。',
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
      flashNotice(mode === 'blur' ? '已添加局部柔化遮罩（可在画布直接拖拽）' : '已添加聚光突出区域');
    },
    [commitProject, currentTime, project.segments, flashNotice]
  );

  const updateMask = useCallback(
    (id: string, patch: Partial<BlurSpotlightMask>) => {
      commitProject((prev) => ({
        ...prev,
        masks: prev.masks.map((m) => (m.id === id ? { ...m, ...patch } : m)),
      }));
    },
    [commitProject]
  );

  const addMarkerAtPlayhead = useCallback(
    (label?: string) => {
      const t = Number(Math.max(0, currentTime).toFixed(2));
      const mk: RecordingMarker = {
        id: nextUid('mk'),
        time: t,
        label: label || `标记 ${project.markers.length + 1} (${t.toFixed(1)}s)`,
      };
      commitProject((prev) => ({
        ...prev,
        markers: [...prev.markers, mk].sort((a, b) => a.time - b.time),
      }));
      flashNotice(`已在 ${t.toFixed(1)}s 添加剪辑标记`);
    },
    [commitProject, currentTime, project.markers.length, flashNotice]
  );

  const deleteMarker = useCallback(
    (id: string) => {
      commitProject((prev) => ({
        ...prev,
        markers: prev.markers.filter((m) => m.id !== id),
      }));
    },
    [commitProject]
  );

  const loadImportedMedia = useCallback(
    (
      name: string,
      videoUrl: string,
      duration: number,
      pointerEvents: PointerEventRecord[] = [],
      videoPath: string | null = null,
      webcamUrl: string | null = null,
      webcamPath: string | null = null,
      markers: RecordingMarker[] = [],
      savedProjectJson: string | null = null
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

      let restoredFromDisk = false;
      commitProject((prev) => {
        const freshBase: ProjectState = {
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
          subtitles: [],
          htmlMotions: [],
          masks: [],
          markers,
        };
        if (savedProjectJson) {
          const restored = deserializeProjectFromDisk(savedProjectJson, freshBase);
          if (restored) {
            restoredFromDisk = true;
            return restored;
          }
        }
        return freshBase;
      });
      setCurrentTime(0);
      setIsPlaying(false);
      setSelection({ kind: 'none', id: null });
      if (restoredFromDisk) {
        flashNotice(`已从工程文件恢复「${name}」的上次剪辑进度`);
      } else {
        flashNotice(
          zooms.length > 0
            ? `已载入「${name}」，自动规划 ${zooms.length} 处运镜${markers.length > 0 ? ` · ${markers.length} 个录制标记` : ''}`
            : `已载入素材「${name}」${markers.length > 0 ? ` · ${markers.length} 个录制标记` : ''}`
        );
      }
    },
    [commitProject, flashNotice]
  );

  const replaceSubtitles = useCallback(
    (cues: SubtitleCue[]) => {
      commitProject((prev) => ({ ...prev, subtitles: cues }));
    },
    [commitProject]
  );

  const updateSubtitleCue = useCallback(
    (id: string, patch: Partial<SubtitleCue>) => {
      commitProject((prev) => ({
        ...prev,
        subtitles: prev.subtitles.map((s) => (s.id === id ? { ...s, ...patch } : s)),
      }));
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


  const toggleMultiSelect = useCallback(
    (kind: GroupableClipKind, id: string) => {
      setMultiSelection((prev) => {
        const exists = prev.some((m) => m.kind === kind && m.id === id);
        let next = exists
          ? prev.filter((m) => !(m.kind === kind && m.id === id))
          : [...prev, { kind, id }];
        // Also seed with current single selection if transitioning from single to multi
        if (
          prev.length === 0 &&
          selection.id &&
          selection.kind !== 'none' &&
          selection.kind !== 'segment' &&
          !(selection.kind === kind && selection.id === id)
        ) {
          next = [{ kind: selection.kind, id: selection.id }, ...next];
        }
        return next;
      });
      setSelection({ kind, id });
    },
    [selection]
  );

  const clearMultiSelection = useCallback(() => {
    setMultiSelection([]);
  }, []);

  const groupSelectedClips = useCallback(() => {
    if (multiSelection.length < 2) {
      flashNotice('请按住 Shift 点击至少 2 个时间轴片段后再编组');
      return;
    }
    const group: ClipGroup = {
      id: nextUid('grp'),
      name: `编组 ${(project.clipGroups?.length ?? 0) + 1}`,
      members: multiSelection.map((m) => ({ ...m })),
    };
    commitProject((prev) => ({
      ...prev,
      clipGroups: [...(prev.clipGroups ?? []), group],
    }));
    flashNotice(`已创建「${group.name}」（包含 ${group.members.length} 个片段）`);
  }, [multiSelection, project.clipGroups, commitProject, flashNotice]);

  const ungroupClipGroup = useCallback(
    (groupId: string) => {
      commitProject((prev) => ({
        ...prev,
        clipGroups: (prev.clipGroups ?? []).filter((g) => g.id !== groupId),
      }));
      flashNotice('已解散片段编组');
    },
    [commitProject, flashNotice]
  );

  const shiftClipsByDelta = useCallback(
    (members: ClipGroupMember[], deltaSec: number) => {
      if (members.length === 0 || Math.abs(deltaSec) < 0.005) return;
      const keySet = new Set(members.map((m) => `${m.kind}:${m.id}`));
      commitProject((prev) => {
        const total = Math.max(4, getTotalOutputDuration(prev.segments));
        return {
          ...prev,
          zoomClips: prev.zoomClips.map((z) => {
            if (!keySet.has(`zoom:${z.id}`)) return z;
            const dur = z.endTime - z.startTime;
            const ns = Number(Math.max(0, Math.min(total - dur, z.startTime + deltaSec)).toFixed(2));
            return { ...z, startTime: ns, endTime: Number((ns + dur).toFixed(2)) };
          }),
          screen3DClips: prev.screen3DClips.map((c) => {
            if (!keySet.has(`screen3d:${c.id}`)) return c;
            const ns = Number(Math.max(0, Math.min(total - c.duration, c.startTime + deltaSec)).toFixed(2));
            return { ...c, startTime: ns };
          }),
          htmlMotions: prev.htmlMotions.map((m) => {
            if (!keySet.has(`motion:${m.id}`)) return m;
            const dur = m.endTime - m.startTime;
            const ns = Number(Math.max(0, Math.min(total - dur, m.startTime + deltaSec)).toFixed(2));
            return { ...m, startTime: ns, endTime: Number((ns + dur).toFixed(2)) };
          }),
          subtitles: prev.subtitles.map((s) => {
            if (!keySet.has(`subtitle:${s.id}`)) return s;
            const dur = s.endTime - s.startTime;
            const ns = Number(Math.max(0, Math.min(total - dur, s.startTime + deltaSec)).toFixed(2));
            return { ...s, startTime: ns, endTime: Number((ns + dur).toFixed(2)) };
          }),
          masks: prev.masks.map((mk) => {
            if (!keySet.has(`mask:${mk.id}`)) return mk;
            const dur = mk.endTime - mk.startTime;
            const ns = Number(Math.max(0, Math.min(total - dur, mk.startTime + deltaSec)).toFixed(2));
            return { ...mk, startTime: ns, endTime: Number((ns + dur).toFixed(2)) };
          }),
        };
      });
    },
    [commitProject]
  );

  const alignSelectedClips = useCallback(
    (mode: 'earliest' | 'playhead') => {
      if (multiSelection.length < 2) return;
      const keySet = new Set(multiSelection.map((m) => `${m.kind}:${m.id}`));
      commitProject((prev) => {
        const starts: number[] = [];
        prev.zoomClips.forEach((z) => keySet.has(`zoom:${z.id}`) && starts.push(z.startTime));
        prev.screen3DClips.forEach((c) => keySet.has(`screen3d:${c.id}`) && starts.push(c.startTime));
        prev.htmlMotions.forEach((m) => keySet.has(`motion:${m.id}`) && starts.push(m.startTime));
        prev.subtitles.forEach((s) => keySet.has(`subtitle:${s.id}`) && starts.push(s.startTime));
        prev.masks.forEach((mk) => keySet.has(`mask:${mk.id}`) && starts.push(mk.startTime));
        const anchor = mode === 'playhead' ? Number(currentTime.toFixed(2)) : Math.min(...starts);
        const total = Math.max(4, getTotalOutputDuration(prev.segments));

        return {
          ...prev,
          zoomClips: prev.zoomClips.map((z) => {
            if (!keySet.has(`zoom:${z.id}`)) return z;
            const dur = z.endTime - z.startTime;
            return { ...z, startTime: anchor, endTime: Number(Math.min(total, anchor + dur).toFixed(2)) };
          }),
          screen3DClips: prev.screen3DClips.map((c) =>
            keySet.has(`screen3d:${c.id}`) ? { ...c, startTime: anchor } : c
          ),
          htmlMotions: prev.htmlMotions.map((m) => {
            if (!keySet.has(`motion:${m.id}`)) return m;
            const dur = m.endTime - m.startTime;
            return { ...m, startTime: anchor, endTime: Number(Math.min(total, anchor + dur).toFixed(2)) };
          }),
          subtitles: prev.subtitles.map((s) => {
            if (!keySet.has(`subtitle:${s.id}`)) return s;
            const dur = s.endTime - s.startTime;
            return { ...s, startTime: anchor, endTime: Number(Math.min(total, anchor + dur).toFixed(2)) };
          }),
          masks: prev.masks.map((mk) => {
            if (!keySet.has(`mask:${mk.id}`)) return mk;
            const dur = mk.endTime - mk.startTime;
            return { ...mk, startTime: anchor, endTime: Number(Math.min(total, anchor + dur).toFixed(2)) };
          }),
        };
      });
      flashNotice(mode === 'playhead' ? '已将选中片段对齐到播放头' : '已将选中片段左边缘对齐');
    },
    [multiSelection, currentTime, commitProject, flashNotice]
  );

  const cutSourceTimeRange = useCallback(
    (startSec: number, endSec: number, reasonLabel = '口误重复段') => {
      if (endSec <= startSec) return;
      commitProject((prev) => ({
        ...prev,
        segments: removeSilencesFromSegments(
          prev.segments,
          [{ start: startSec, end: endSec, duration: endSec - startSec }],
          0.02,
          () => nextUid('seg')
        ),
      }));
      flashNotice(`已波纹剪除${reasonLabel} (${startSec.toFixed(1)}s - ${endSec.toFixed(1)}s)`);
    },
    [commitProject, flashNotice]
  );

  const getLatestProject = useCallback(() => projectRef.current, []);

  const addCustomZoomClip = useCallback(
    (clip: Omit<ZoomAnimationClip, 'id'>): ZoomAnimationClip => {
      const created: ZoomAnimationClip = { id: nextUid('zoom'), ...clip };
      commitProject((prev) => ({
        ...prev,
        zoomClips: [...prev.zoomClips, created].sort((a, b) => a.startTime - b.startTime),
      }));
      return created;
    },
    [commitProject]
  );

  const addCustomScreen3DClip = useCallback(
    (clip: Omit<ScreenMotionClip, 'id'>): ScreenMotionClip => {
      const created: ScreenMotionClip = { id: nextUid('3d'), ...clip };
      commitProject((prev) => ({
        ...prev,
        screen3DClips: [...prev.screen3DClips, created].sort((a, b) => a.startTime - b.startTime),
      }));
      return created;
    },
    [commitProject]
  );

  const addCustomMask = useCallback(
    (mask: Omit<BlurSpotlightMask, 'id'>): BlurSpotlightMask => {
      const created: BlurSpotlightMask = { id: nextUid('mask'), ...mask };
      commitProject((prev) => ({
        ...prev,
        masks: [...prev.masks, created],
      }));
      return created;
    },
    [commitProject]
  );

  const addCustomHtmlMotion = useCallback(
    (motion: Omit<HTMLMotionOverlay, 'id'>): HTMLMotionOverlay => {
      const created: HTMLMotionOverlay = { id: nextUid('motion'), ...motion };
      commitProject((prev) => ({
        ...prev,
        htmlMotions: [...prev.htmlMotions, created],
      }));
      return created;
    },
    [commitProject]
  );

  const splitAtOutputTime = useCallback(
    (targetTime: number): boolean => {
      const cur = projectRef.current;
      const mapped = mapOutputTimeToSource(cur.segments, targetTime);
      if (!mapped) return false;
      const seg = mapped.segment;
      const localOffset = mapped.sourceTime - seg.sourceStart;
      if (localOffset < 0.08 || seg.sourceDuration - localOffset < 0.08) return false;
      commitProject((prev) => {
        const idx = prev.segments.findIndex((s) => s.id === seg.id);
        if (idx < 0) return prev;
        const target = prev.segments[idx];
        const first: RecordingSegment = {
          ...target,
          sourceDuration: Number(localOffset.toFixed(3)),
        };
        const second: RecordingSegment = {
          ...target,
          id: nextUid('seg'),
          label: `${target.label} (2)`,
          sourceStart: Number((target.sourceStart + localOffset).toFixed(3)),
          sourceDuration: Number((target.sourceDuration - localOffset).toFixed(3)),
        };
        const nextSegs = [...prev.segments];
        nextSegs.splice(idx, 1, first, second);
        return { ...prev, segments: nextSegs };
      });
      return true;
    },
    [commitProject]
  );

  const removeClipsByIds = useCallback(
    (ids: string[]): number => {
      const idSet = new Set(ids);
      let removedCount = 0;
      commitProject((prev) => {
        const countRemoved = <T extends { id: string }>(arr: T[]) => {
          const next = arr.filter((x) => !idSet.has(x.id));
          removedCount += arr.length - next.length;
          return next;
        };
        const nextSegs =
          prev.segments.length > 1
            ? prev.segments.filter((s) => !idSet.has(s.id))
            : prev.segments;
        if (nextSegs.length > 0) {
          removedCount += prev.segments.length - nextSegs.length;
        }
        return {
          ...prev,
          segments: nextSegs.length > 0 ? nextSegs : prev.segments,
          zoomClips: countRemoved(prev.zoomClips),
          screen3DClips: countRemoved(prev.screen3DClips),
          masks: countRemoved(prev.masks),
          htmlMotions: countRemoved(prev.htmlMotions),
          subtitles: countRemoved(prev.subtitles),
          markers: countRemoved(prev.markers),
        };
      });
      return removedCount;
    },
    [commitProject]
  );

  const updateClipById = useCallback(
    (id: string, patch: Record<string, unknown>): boolean => {
      let found = false;
      commitProject((prev) => {
        if (prev.zoomClips.some((z) => z.id === id)) {
          found = true;
          return {
            ...prev,
            zoomClips: prev.zoomClips.map((z) =>
              z.id === id ? { ...z, ...(patch as Partial<ZoomAnimationClip>) } : z
            ),
          };
        }
        if (prev.screen3DClips.some((c) => c.id === id)) {
          found = true;
          return {
            ...prev,
            screen3DClips: prev.screen3DClips.map((c) => {
              if (c.id !== id) return c;
              const targetPatch =
                patch.target && typeof patch.target === 'object'
                  ? { ...c.target, ...(patch.target as Partial<ScreenMotionClip['target']>) }
                  : c.target;
              return { ...c, ...(patch as Partial<ScreenMotionClip>), target: targetPatch };
            }),
          };
        }
        if (prev.masks.some((m) => m.id === id)) {
          found = true;
          return {
            ...prev,
            masks: prev.masks.map((m) =>
              m.id === id ? { ...m, ...(patch as Partial<BlurSpotlightMask>) } : m
            ),
          };
        }
        if (prev.htmlMotions.some((m) => m.id === id)) {
          found = true;
          return {
            ...prev,
            htmlMotions: prev.htmlMotions.map((m) =>
              m.id === id ? { ...m, ...(patch as Partial<HTMLMotionOverlay>) } : m
            ),
          };
        }
        if (prev.subtitles.some((s) => s.id === id)) {
          found = true;
          return {
            ...prev,
            subtitles: prev.subtitles.map((s) =>
              s.id === id ? { ...s, ...(patch as Partial<SubtitleCue>) } : s
            ),
          };
        }
        if (prev.segments.some((s) => s.id === id)) {
          found = true;
          return {
            ...prev,
            segments: prev.segments.map((s) =>
              s.id === id ? { ...s, ...(patch as Partial<RecordingSegment>) } : s
            ),
          };
        }
        return prev;
      });
      return found;
    },
    [commitProject]
  );

  const cutOutputRanges = useCallback(
    (ranges: { start: number; end: number }[]): number => {
      const valid = ranges
        .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start + 0.03)
        .sort((a, b) => a.start - b.start);
      if (valid.length === 0) return 0;

      const curSegs = projectRef.current.segments;
      const sourceIntervals: { start: number; end: number; duration: number }[] = [];
      for (const r of valid) {
        const mStart = mapOutputTimeToSource(curSegs, r.start);
        const mEnd = mapOutputTimeToSource(curSegs, Math.max(r.start + 0.02, r.end - 0.001));
        if (mStart && mEnd && mEnd.sourceTime > mStart.sourceTime + 0.02) {
          sourceIntervals.push({
            start: mStart.sourceTime,
            end: mEnd.sourceTime,
            duration: mEnd.sourceTime - mStart.sourceTime,
          });
        }
      }
      if (sourceIntervals.length === 0) return 0;

      commitProject((prev) => ({
        ...prev,
        segments: removeSilencesFromSegments(prev.segments, sourceIntervals, 0.02, () =>
          nextUid('seg')
        ),
      }));
      return sourceIntervals.length;
    },
    [commitProject]
  );

  return {
    project,
    getLatestProject,
    addCustomZoomClip,
    addCustomScreen3DClip,
    addCustomMask,
    addCustomHtmlMotion,
    splitAtOutputTime,
    removeClipsByIds,
    updateClipById,
    cutOutputRanges,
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
    multiSelection,
    toggleMultiSelect,
    clearMultiSelection,
    groupSelectedClips,
    ungroupClipGroup,
    shiftClipsByDelta,
    alignSelectedClips,
    cutSourceTimeRange,
    copiedAppearance,
    setCopiedAppearance,
    copyAppearance,
    pasteAppearance,
    copySelectedItem,
    pasteCopiedItem,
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
    updateMask,
    addMarkerAtPlayhead,
    deleteMarker,
    loadImportedMedia,
    replaceSubtitles,
    updateSubtitleCue,
    updateZoomClip,
    updateScreen3DClip,
    deleteSelectedItem,
  };
}

export type EditorStore = ReturnType<typeof useEditorStore>;
