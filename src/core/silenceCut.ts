import type { RecordingSegment, SceneAppearance } from './types';

export interface SilenceRange {
  start: number;
  end: number;
  duration: number;
}

/**
 * Cuts detected silent/dead-air source time ranges out of timeline segments
 * while keeping natural breath padding so speech never sounds abruptly clipped.
 */
export function removeSilencesFromSegments(
  segments: RecordingSegment[],
  silences: SilenceRange[],
  paddingSec = 0.08,
  idGen: () => string = () => `seg-${Math.random().toString(36).slice(2, 8)}`
): RecordingSegment[] {
  if (segments.length === 0 || silences.length === 0) return segments;

  const cutIntervals = silences
    .map((s) => ({
      start: s.start + paddingSec,
      end: s.end - paddingSec,
    }))
    .filter((iv) => iv.end - iv.start >= 0.15)
    .sort((a, b) => a.start - b.start);

  if (cutIntervals.length === 0) return segments;

  const result: RecordingSegment[] = [];
  let segIndex = 1;

  for (const seg of segments) {
    if (seg.isFreezeFrame) {
      result.push({ ...seg });
      continue;
    }

    const segStart = seg.sourceStart;
    const segEnd = seg.sourceStart + seg.sourceDuration;
    let cursor = segStart;

    for (const cut of cutIntervals) {
      if (cut.end <= cursor) continue;
      if (cut.start >= segEnd) break;

      const keepEnd = Math.min(segEnd, cut.start);
      if (keepEnd - cursor >= 0.15) {
        result.push({
          ...seg,
          id: idGen(),
          label: `第 ${segIndex++} 段`,
          sourceStart: Number(cursor.toFixed(3)),
          sourceDuration: Number((keepEnd - cursor).toFixed(3)),
        });
      }
      cursor = Math.max(cursor, Math.min(segEnd, cut.end));
    }

    if (segEnd - cursor >= 0.15) {
      result.push({
        ...seg,
        id: idGen(),
        label: `第 ${segIndex++} 段`,
        sourceStart: Number(cursor.toFixed(3)),
        sourceDuration: Number((segEnd - cursor).toFixed(3)),
      });
    }
  }

  return result.length > 0 ? result : segments;
}

export interface SceneStylePreset {
  id: string;
  name: string;
  patch: Partial<SceneAppearance>;
}

export const BUILTIN_SCENE_PRESETS: SceneStylePreset[] = [
  {
    id: 'preset-ocean',
    name: '深海演示',
    patch: {
      aspectRatio: '16:9',
      backgroundKind: 'fluid-ocean',
      animatedBackground: true,
      padding: 64,
      cornerRadius: 16,
      shadowStrength: 70,
      mockup: 'windows11',
    },
  },
  {
    id: 'preset-sand',
    name: '暖砂极简',
    patch: {
      aspectRatio: '16:9',
      backgroundKind: 'warm-sand',
      animatedBackground: false,
      padding: 72,
      cornerRadius: 18,
      shadowStrength: 45,
      mockup: 'macos',
    },
  },
  {
    id: 'preset-studio',
    name: '暗黑代码台',
    patch: {
      aspectRatio: '16:9',
      backgroundKind: 'graphite-studio',
      animatedBackground: true,
      padding: 48,
      cornerRadius: 12,
      shadowStrength: 82,
      mockup: 'minimal-glass',
    },
  },
  {
    id: 'preset-vertical',
    name: '竖屏短视频',
    patch: {
      aspectRatio: '9:16',
      backgroundKind: 'sunset-terracotta',
      animatedBackground: true,
      padding: 42,
      cornerRadius: 20,
      shadowStrength: 64,
      mockup: 'none',
    },
  },
];
