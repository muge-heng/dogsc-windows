import type { PerformanceConfig, PerformancePresetId } from './types';

export const PERFORMANCE_PRESETS: Record<
  Exclude<PerformancePresetId, 'custom'>,
  PerformanceConfig
> = {
  eco: {
    preset: 'eco',
    previewQuality: 'smooth',
    previewMaxFps: 30,
    previewScale: 0.5,
    captureFps: 30,
    encoder: 'auto',
    exportThreads: 4,
    exportPriority: 'below-normal',
    idleThrottleEnabled: true,
    idleThrottleDelayMs: 1200,
    reduceUiMotion: true,
    pauseAnimatedBgInPreview: true,
    lowPrecisionBlurInPreview: true,
    maxCacheMemoryMb: 256,
    showResourceOverlay: true,
  },
  balanced: {
    preset: 'balanced',
    previewQuality: 'smooth',
    previewMaxFps: 30,
    previewScale: 0.75,
    captureFps: 60,
    encoder: 'auto',
    exportThreads: 0,
    exportPriority: 'normal',
    idleThrottleEnabled: true,
    idleThrottleDelayMs: 2000,
    reduceUiMotion: false,
    pauseAnimatedBgInPreview: false,
    lowPrecisionBlurInPreview: false,
    maxCacheMemoryMb: 512,
    showResourceOverlay: false,
  },
  max: {
    preset: 'max',
    previewQuality: 'native',
    previewMaxFps: 60,
    previewScale: 1.0,
    captureFps: 60,
    encoder: 'auto',
    exportThreads: 0,
    exportPriority: 'high',
    idleThrottleEnabled: false,
    idleThrottleDelayMs: 5000,
    reduceUiMotion: false,
    pauseAnimatedBgInPreview: false,
    lowPrecisionBlurInPreview: false,
    maxCacheMemoryMb: 1024,
    showResourceOverlay: false,
  },
};

export function applyPerformancePreset(
  preset: Exclude<PerformancePresetId, 'custom'>
): PerformanceConfig {
  return { ...PERFORMANCE_PRESETS[preset] };
}

export function patchPerformanceConfig(
  current: PerformanceConfig,
  patch: Partial<PerformanceConfig>
): PerformanceConfig {
  const next: PerformanceConfig = { ...current, ...patch };
  // Detect whether next still matches one of the built-in presets
  for (const id of ['eco', 'balanced', 'max'] as const) {
    const base = PERFORMANCE_PRESETS[id];
    const keys = Object.keys(base) as (keyof PerformanceConfig)[];
    const matches = keys.every((k) => k === 'preset' || next[k] === base[k]);
    if (matches) {
      return { ...next, preset: id };
    }
  }
  return { ...next, preset: 'custom' };
}

export function computeEffectiveRenderParams(
  config: PerformanceConfig,
  isPlaying: boolean,
  isWindowVisible: boolean,
  idleMs: number
): {
  shouldRender: boolean;
  targetFps: number;
  renderScale: number;
  allowAnimatedBg: boolean;
  blurRadiusFactor: number;
  isIdleThrottled: boolean;
} {
  if (!isWindowVisible && config.idleThrottleEnabled) {
    return {
      shouldRender: false,
      targetFps: 0,
      renderScale: config.previewScale,
      allowAnimatedBg: false,
      blurRadiusFactor: 0.5,
      isIdleThrottled: true,
    };
  }

  if (!isPlaying && config.idleThrottleEnabled && idleMs >= config.idleThrottleDelayMs) {
    return {
      shouldRender: false,
      targetFps: 0,
      renderScale: config.previewScale,
      allowAnimatedBg: false,
      blurRadiusFactor: config.lowPrecisionBlurInPreview ? 0.5 : 1,
      isIdleThrottled: true,
    };
  }

  const renderScale =
    config.previewQuality === 'native' ? 1.0 : Math.min(config.previewScale, 0.75);
  const targetFps =
    config.previewQuality === 'native'
      ? Math.max(config.previewMaxFps, 60)
      : config.previewMaxFps;

  return {
    shouldRender: true,
    targetFps,
    renderScale,
    allowAnimatedBg: !config.pauseAnimatedBgInPreview,
    blurRadiusFactor: config.lowPrecisionBlurInPreview ? 0.5 : 1.0,
    isIdleThrottled: false,
  };
}

export function estimatePerformanceScore(config: PerformanceConfig): {
  label: string;
  loadTier: 'low' | 'medium' | 'high';
  estimatedRamMb: number;
} {
  let points = 0;
  if (config.previewQuality === 'native') points += 3;
  else if (config.previewScale >= 0.75) points += 2;
  else points += 1;

  if (config.previewMaxFps >= 60) points += 2;
  else points += 1;

  if (config.captureFps >= 60) points += 2;
  else points += 1;

  if (!config.idleThrottleEnabled) points += 1;
  if (!config.pauseAnimatedBgInPreview) points += 1;

  const estimatedRamMb = Math.round(140 + config.maxCacheMemoryMb * 0.45 + points * 18);
  if (points <= 4) {
    return { label: '极低占用', loadTier: 'low', estimatedRamMb };
  }
  if (points <= 7) {
    return { label: '均衡省电', loadTier: 'medium', estimatedRamMb };
  }
  return { label: '性能全开', loadTier: 'high', estimatedRamMb };
}
