// Ported faithfully from upstream laogou717/dogsc:
// Sources/RecorderCore/AutoZoomPlanner.swift

import { mapPointerEventsBySegment } from './timelineMap';
import type {
  PointerEventRecord,
  RecordingSegment,
  ZoomAnimationClip,
  ZoomEasingPreset,
} from './types';

export interface AutoZoomOptions {
  zoomScale?: number;
  easing?: ZoomEasingPreset;
  transitionDuration?: number;
  clusterGapSeconds?: number;
  holdTailSeconds?: number;
  leadInBeforeClickSeconds?: number;
}

/**
 * Plans click-driven automatic zoom clips per retained timeline segment.
 * Faithfully matches upstream behavior:
 * 1. Drops the physical stop click (last click in recording) before planning.
 * 2. Plans each timeline segment independently so zoom never bridges across cuts.
 * 3. Clusters rapid clicks into a single smooth zoomed span and clamps to segment bounds.
 */
export function planAutoZoomClips(
  segments: RecordingSegment[],
  pointerEvents: PointerEventRecord[],
  options: AutoZoomOptions = {}
): ZoomAnimationClip[] {
  const zoomScale = options.zoomScale ?? 1.6;
  const easing = options.easing ?? 'spring';
  const transition = Math.min(Math.max(options.transitionDuration ?? 0.7, 0), 5);
  const clusterGap = options.clusterGapSeconds ?? 2.4;
  const holdTail = options.holdTailSeconds ?? 1.35;
  const leadIn = options.leadInBeforeClickSeconds ?? 0.25;

  // Drop the physical stop click once before cuts (matching upstream)
  const ordered = [...pointerEvents].sort((a, b) => a.time - b.time);
  let lastClickIdx = -1;
  for (let i = ordered.length - 1; i >= 0; i--) {
    if (ordered[i].kind === 'leftClick' || ordered[i].kind === 'rightClick') {
      lastClickIdx = i;
      break;
    }
  }
  const contentEvents =
    lastClickIdx >= 0
      ? [...ordered.slice(0, lastClickIdx), ...ordered.slice(lastClickIdx + 1)]
      : ordered;

  const mappedSegments = mapPointerEventsBySegment(segments, contentEvents);
  const results: ZoomAnimationClip[] = [];
  let seq = 1;

  for (const seg of mappedSegments) {
    const clicks = seg.events.filter(
      (ev) => ev.kind === 'leftClick' || ev.kind === 'rightClick'
    );
    if (clicks.length === 0) continue;

    // Group nearby clicks into clusters
    const clusters: PointerEventRecord[][] = [];
    for (const click of clicks) {
      const current = clusters[clusters.length - 1];
      if (!current) {
        clusters.push([click]);
      } else {
        const prev = current[current.length - 1];
        if (click.time - prev.time <= clusterGap) {
          current.push(click);
        } else {
          clusters.push([click]);
        }
      }
    }

    for (const cluster of clusters) {
      const first = cluster[0];
      const last = cluster[cluster.length - 1];
      const rawStart = Math.max(seg.outputStart, first.time - leadIn);
      const rawEnd = Math.min(seg.outputEnd, last.time + holdTail);
      if (rawEnd - rawStart < 0.45) continue;

      // Average click focus constrained inside safe viewport inset
      const avgX = cluster.reduce((acc, c) => acc + c.location.x, 0) / cluster.length;
      const avgY = cluster.reduce((acc, c) => acc + c.location.y, 0) / cluster.length;
      const duration = rawEnd - rawStart;
      const enterDuration = Math.min(transition, duration * 0.45);
      const exitDuration = Math.min(transition, Math.max(seg.outputEnd - rawEnd, duration * 0.35));

      results.push({
        id: `auto-zoom-${seq++}`,
        startTime: Number(rawStart.toFixed(3)),
        endTime: Number(rawEnd.toFixed(3)),
        scale: zoomScale,
        focus: {
          x: Math.min(Math.max(avgX, 0.08), 0.92),
          y: Math.min(Math.max(avgY, 0.08), 0.92),
        },
        origin: 'automatic',
        paceMode: 'hold',
        easing,
        enterDuration: Number(enterDuration.toFixed(3)),
        exitDuration: Number(Math.min(exitDuration, duration * 0.45).toFixed(3)),
      });
    }
  }

  return results;
}
