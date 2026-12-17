export interface NormalizedPoint {
  x: number;
  y: number;
}

export interface NormalizedCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PointerEventKind = 'move' | 'leftClick' | 'rightClick';
export type CursorAssetID = 'arrow' | 'ibeam' | 'pointer' | 'crosshair';

export interface PointerEventRecord {
  time: number;
  location: NormalizedPoint;
  kind: PointerEventKind;
  cursorAssetID?: CursorAssetID;
}

export type ZoomKeyframeOrigin = 'automatic' | 'manual';

export type ZoomEasingPreset =
  | 'linear'
  | 'quadratic'
  | 'cubic'
  | 'quintic'
  | 'spring'
  | 'custom';

export type MotionPaceMode = 'hold' | 'slowPush';

export interface ZoomBezierCurveData {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface ZoomAnimationClip {
  id: string;
  startTime: number;
  endTime: number;
  scale: number;
  focus: NormalizedPoint;
  origin: ZoomKeyframeOrigin;
  paceMode: MotionPaceMode;
  easing: ZoomEasingPreset;
  customCurve?: ZoomBezierCurveData;
  enterDuration: number;
  exitDuration: number;
}

export interface ScreenMotionState {
  position: NormalizedPoint;
  scale: number;
  rotationX: number; // pitch (-35..35 deg)
  rotationY: number; // yaw (-45..45 deg)
  rotationZ: number; // roll (-20..20 deg)
  perspective: number; // default 0.65
}

export interface ScreenMotionClip {
  id: string;
  startTime: number;
  duration: number;
  leadInDuration: number;
  returnDuration: number;
  easing: ZoomEasingPreset;
  target: ScreenMotionState;
  origin: ZoomKeyframeOrigin;
  dynamicTilt: boolean;
  paceMode: MotionPaceMode;
}

export interface RecordingSegment {
  id: string;
  sourceId: string;
  label: string;
  sourceStart: number;
  sourceDuration: number;
  playbackRate: number;
  isFreezeFrame?: boolean;
  freezeSourceTime?: number;
  crop?: NormalizedCrop;
}

export interface ResolvedRecordingSegment extends RecordingSegment {
  outputStart: number;
  outputDuration: number;
  outputEnd: number;
  sourceEnd: number;
}

export interface SubtitleCue {
  id: string;
  startTime: number;
  endTime: number;
  primaryText: string;
  secondaryText?: string;
}

export interface HTMLMotionOverlay {
  id: string;
  name: string;
  templateId: 'step-badge' | 'callout-pill' | 'lower-third' | 'key-shortcut';
  startTime: number;
  endTime: number;
  x: number; // 0..100%
  y: number; // 0..100%
  scale: number; // 50..200%
  opacity: number; // 0..100%
  rotation: number; // deg
  titleText: string;
  subtitleText: string;
  badgeText: string;
  textColor: string;
  accentColor: string;
  bgColor: string;
}

export interface BlurSpotlightMask {
  id: string;
  mode: 'blur' | 'spotlight';
  startTime: number;
  endTime: number;
  x: number; // 0..1
  y: number; // 0..1
  width: number; // 0..1
  height: number; // 0..1
  strength: number; // 0..100
  cornerRadius: number;
}

export interface RecordingMarker {
  id: string;
  time: number;
  label: string;
}

export type GroupableClipKind = 'zoom' | 'screen3d' | 'motion' | 'subtitle' | 'mask';

export interface ClipGroupMember {
  kind: GroupableClipKind;
  id: string;
}

export interface ClipGroup {
  id: string;
  name: string;
  members: ClipGroupMember[];
}

export type BackgroundStyleKind =
  | 'fluid-ocean'
  | 'warm-sand'
  | 'graphite-studio'
  | 'aurora-mist'
  | 'sunset-terracotta'
  | 'solid'
  | 'image-wallpaper'
  | 'video-wallpaper';

export type WindowMockupKind = 'none' | 'macos' | 'windows11' | 'minimal-glass';
export type AspectRatioPreset = '16:9' | '9:16' | '1:1' | '4:3';
export type OpeningTransitionKind = 'none' | 'gather' | 'slide' | 'light-3d';

export interface SceneAppearance {
  aspectRatio: AspectRatioPreset;
  backgroundKind: BackgroundStyleKind;
  solidColor: string;
  animatedBackground: boolean;
  wallpaperUrl?: string | null;
  wallpaperBlur?: number; // 0..32 px
  wallpaperOpacity?: number; // 20..100 %
  padding: number; // 0..160
  cornerRadius: number; // 0..36
  shadowStrength: number; // 0..100
  mockup: WindowMockupKind;
  mockupTitle: string;
  cursorStyle: 'system' | 'macos-dark' | 'minimal-ring';
  cursorScale: number; // 0.6..2.5
  clickFeedback: boolean;
  hideIdleCursor: boolean;
  cameraEnabled: boolean;
  cameraCorner: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
  cameraSize: number; // 12..36 (%)
  cameraShape: 'circle' | 'rounded';
  cameraMirror: boolean;
  cameraBeautyEnabled?: boolean;
  cameraSkinSmooth?: number; // 0..100
  cameraBrightness?: number; // -30..30
  cameraWarmth?: number; // -30..30
  cameraPortraitZoom?: number; // 1.0..1.8
  cameraPortraitOffsetY?: number; // -25..25 (%)
  audioVolume: number; // 0..150 (%)
  voiceDucking: boolean;
  openingTransition: OpeningTransitionKind;
  openingDuration: number; // 0.3..1.5s
  subtitleVisible: boolean;
  subtitleFontSize: number;
}

export type PerformancePresetId = 'eco' | 'balanced' | 'max' | 'custom';
export type EncoderPreference = 'auto' | 'nvenc' | 'qsv' | 'amf' | 'x264';
export type ProcessPriorityLevel = 'below-normal' | 'normal' | 'high';

export interface PerformanceConfig {
  preset: PerformancePresetId;
  previewQuality: 'smooth' | 'native'; // 流畅 vs 原画
  previewMaxFps: 24 | 30 | 60;
  previewScale: 0.5 | 0.75 | 1.0;
  captureFps: 30 | 60;
  encoder: EncoderPreference;
  exportThreads: number; // 0 = auto
  exportPriority: ProcessPriorityLevel;
  idleThrottleEnabled: boolean;
  idleThrottleDelayMs: number;
  reduceUiMotion: boolean;
  pauseAnimatedBgInPreview: boolean;
  lowPrecisionBlurInPreview: boolean;
  maxCacheMemoryMb: 256 | 512 | 1024;
  showResourceOverlay: boolean;
}

export interface SystemResourceStats {
  cpuUsagePercent: number;
  memoryUsedMb: number;
  memoryTotalMb: number;
  previewFps: number;
  droppedFrames: number;
  activeEncoder: string;
  isIdleThrottled: boolean;
  isNativeTauri: boolean;
}

export interface ExportRequest {
  format: 'mp4' | 'm4a' | 'webm';
  codec: 'h264' | 'hevc';
  resolution: '1080p' | '1440p' | '4k';
  fps: 30 | 60;
  quality: 'compact' | 'balanced' | 'high';
  encoder: EncoderPreference;
  outputPath?: string;
}

export interface ProjectState {
  id: string;
  name: string;
  sourceDuration: number;
  sourceVideoUrl: string | null;
  sourceVideoPath: string | null;
  sourceWebcamUrl?: string | null;
  sourceWebcamPath?: string | null;
  isDemoMode: boolean;
  segments: RecordingSegment[];
  pointerEvents: PointerEventRecord[];
  zoomClips: ZoomAnimationClip[];
  screen3DClips: ScreenMotionClip[];
  subtitles: SubtitleCue[];
  htmlMotions: HTMLMotionOverlay[];
  masks: BlurSpotlightMask[];
  markers: RecordingMarker[];
  clipGroups?: ClipGroup[];
  appearance: SceneAppearance;
}
