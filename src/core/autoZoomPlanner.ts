// Ported 1:1 from upstream laogou717/dogsc:
// Sources/RecorderCore/AutoZoomPlanner.swift

import { mapPointerEventsBySegment } from './timelineMap';
import type {
  NormalizedPoint,
  PointerEventRecord,
  RecordingSegment,
  ZoomAnimationClip,
  ZoomEasingPreset,
} from './types';

export interface AutoZoomOptions {
  zoomScale?: number;
  easing?: ZoomEasingPreset;
  transitionDuration?: number;
  clickGroupGap?: number;
  holdDuration?: number;
  safeInset?: number;
  activityIdleGap?: number;
  settleHold?: number;
}

const ADJACENCY_TOLERANCE = 1 / 120;

interface PointerClick {
  time: number;
  location: NormalizedPoint;
}

interface SpatialFocusGroup {
  firstTime: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function constrainPoint(pt: NormalizedPoint, safeInset: number): NormalizedPoint {
  const inset = Math.min(Math.max(safeInset, 0), 0.5);
  return {
    x: Math.min(Math.max(pt.x, inset), 1 - inset),
    y: Math.min(Math.max(pt.y, inset), 1 - inset),
  };
}

function spatialFocusGroups(
  clicks: PointerClick[],
  maximumSpanX: number,
  maximumSpanY: number
): SpatialFocusGroup[] {
  const groups: SpatialFocusGroup[] = [];
  for (const click of clicks) {
    const last = groups[groups.length - 1];
    if (
      last &&
      Math.max(last.maxX, click.location.x) - Math.min(last.minX, click.location.x) <= maximumSpanX &&
      Math.max(last.maxY, click.location.y) - Math.min(last.minY, click.location.y) <= maximumSpanY
    ) {
      last.minX = Math.min(last.minX, click.location.x);
      last.maxX = Math.max(last.maxX, click.location.x);
      last.minY = Math.min(last.minY, click.location.y);
      last.maxY = Math.max(last.maxY, click.location.y);
    } else {
      groups.push({
        firstTime: click.time,
        minX: click.location.x,
        maxX: click.location.x,
        minY: click.location.y,
        maxY: click.location.y,
      });
    }
  }
  return groups;
}

function lastClickIndexAtOrBefore(time: number, clicks: PointerClick[]): number {
  let lo = 0;
  let hi = clicks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (clicks[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? -1 : lo - 1;
}

function firstEventIndexAfter(time: number, events: PointerEventRecord[]): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Exact 1:1 port of AutoZoomPlanner.extendingAutomaticHoldsThroughPointerActivity:
 * Keeps the final stable region of each click group alive while pointer activity
 * remains continuous (within activityIdleGap=1.4s), then allows settleHold=0.55s.
 */
function extendAutomaticHoldsThroughPointerActivity(
  planned: ZoomAnimationClip[],
  clicks: PointerClick[],
  pointerEvents: PointerEventRecord[],
  activityIdleGap: number,
  settleHold: number
): ZoomAnimationClip[] {
  if (planned.length === 0 || clicks.length === 0) return planned;
  const orderedEvents = pointerEvents
    .filter((e) => Number.isFinite(e.time) && e.time >= 0)
    .sort((a, b) => a.time - b.time);

  const result = planned.map((c) => ({ ...c }));
  for (let i = 0; i < result.length; i++) {
    if (result[i].exitDuration <= 0.001) continue;
    const clip = result[i];
    const lastIdx = lastClickIndexAtOrBefore(clip.endTime + 0.0001, clicks);
    if (lastIdx < 0) continue;
    const lastClick = clicks[lastIdx];
    if (lastClick.time < clip.startTime - 0.0001) continue;

    const nextStart = i + 1 < result.length ? result[i + 1].startTime : Number.POSITIVE_INFINITY;
    let prevActivityTime = lastClick.time;
    let activityEndTime = lastClick.time;
    let evIdx = firstEventIndexAfter(lastClick.time, orderedEvents);

    while (evIdx < orderedEvents.length) {
      const ev = orderedEvents[evIdx];
      if (ev.time >= nextStart - 0.0001) break;
      if (ev.time - prevActivityTime > activityIdleGap) break;
      prevActivityTime = ev.time;
      activityEndTime = ev.time;
      evIdx++;
    }

    if (activityEndTime <= lastClick.time + 0.0001) continue;
    const extendedEnd = Math.min(Math.max(clip.endTime, activityEndTime + settleHold), nextStart);
    if (extendedEnd <= clip.endTime + 0.0001) continue;

    result[i].endTime = extendedEnd;
    if (Number.isFinite(nextStart)) {
      result[i].exitDuration = Math.min(result[i].exitDuration, Math.max(nextStart - extendedEnd, 0));
    }
  }
  return result;
}

/**
 * Exact 1:1 port of AutoZoomPlanner.mergingConnectedAutomaticEnvelopes:
 * Folds touching planner-shaped automatic clips into one continuous zoom envelope
 * so one persistent spring camera controller owns the entire interaction burst
 * without stop/start restarts between clicks.
 */
function mergeConnectedAutomaticEnvelopes(animations: ZoomAnimationClip[]): ZoomAnimationClip[] {
  const ordered = [...animations].sort((a, b) =>
    a.startTime === b.startTime ? a.id.localeCompare(b.id) : a.startTime - b.startTime
  );
  const result: ZoomAnimationClip[] = [];
  const tol = 0.000001;

  for (const anim of ordered) {
    const prev = result[result.length - 1];
    if (
      prev &&
      prev.origin === 'automatic' &&
      anim.origin === 'automatic' &&
      prev.exitDuration <= ADJACENCY_TOLERANCE &&
      Math.abs(prev.endTime - anim.startTime) <= ADJACENCY_TOLERANCE &&
      Math.abs(prev.scale - anim.scale) <= tol &&
      prev.easing === anim.easing
    ) {
      prev.endTime = Math.max(prev.endTime, anim.endTime);
      prev.exitDuration = anim.exitDuration;
    } else {
      result.push({ ...anim });
    }
  }
  return result;
}

/**
 * Plans click-driven automatic zoom clips per retained timeline segment,
 * matching upstream laogou717/dogsc AutoZoomPlanner.swift 1:1:
 * 1. Drops the physical stop click (last click in recording) before cuts.
 * 2. Groups clicks temporally (clickGroupGap = 1.4s), then into spatial focus groups
 *    (maximumSpanX = visibleExtent * 0.50, maximumSpanY = visibleExtent * 0.70).
 * 3. Extends holds through continuous pointer activity (activityIdleGap = 1.4s, settleHold = 0.55s).
 * 4. Merges connected automatic envelopes into persistent camera spans.
 */
export function planAutoZoomClips(
  segments: RecordingSegment[],
  pointerEvents: PointerEventRecord[],
  options: AutoZoomOptions = {}
): ZoomAnimationClip[] {
  const zoomScale = options.zoomScale ?? 1.6;
  const easing = options.easing ?? 'spring';
  const transition = Math.min(Math.max(options.transitionDuration ?? 0.7, 0), 5);
  const clickGroupGap = options.clickGroupGap ?? 1.4;
  const holdDuration = options.holdDuration ?? 0.9;
  const safeInset = options.safeInset ?? 0.12;
  const activityIdleGap = options.activityIdleGap ?? 1.4;
  const settleHold = options.settleHold ?? 0.55;

  // Drop the physical stop click once before cuts (matching upstream)
  const ordered = [...pointerEvents]
    .filter((e) => Number.isFinite(e.time) && e.time >= 0)
    .sort((a, b) => a.time - b.time);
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
  const allClips: ZoomAnimationClip[] = [];
  let seq = 1;

  for (const seg of mappedSegments) {
    const clicks: PointerClick[] = seg.events
      .filter((ev) => ev.kind === 'leftClick' || ev.kind === 'rightClick')
      .map((ev) => ({ time: ev.time, location: ev.location }))
      .sort((a, b) => a.time - b.time);
    if (clicks.length === 0) continue;

    // 1. Temporal click groups (clickGroupGap = 1.4s)
    const temporalGroups: PointerClick[][] = [];
    for (const click of clicks) {
      const lastGroup = temporalGroups[temporalGroups.length - 1];
      if (lastGroup && click.time - lastGroup[lastGroup.length - 1].time <= clickGroupGap) {
        lastGroup.push(click);
      } else {
        temporalGroups.push([click]);
      }
    }

    // 2. Spatial focus groups inside each temporal burst
    const segPlanned: ZoomAnimationClip[] = [];
    let earliestNextStart = seg.outputStart;
    const visibleExtent = 1 / Math.max(zoomScale, 1);

    for (const temporalGroup of temporalGroups) {
      const first = temporalGroup[0];
      const last = temporalGroup[temporalGroup.length - 1];
      if (!first || !last) continue;

      const focusGroups = spatialFocusGroups(
        temporalGroup,
        visibleExtent * 0.5,
        visibleExtent * 0.7
      );
      if (focusGroups.length === 0) continue;

      const starts: number[] = [];
      starts.push(Math.max(first.time - transition * 0.18, earliestNextStart, seg.outputStart));
      for (let i = 1; i < focusGroups.length; i++) {
        const minStart = starts[starts.length - 1] + 0.16;
        starts.push(Math.max(focusGroups[i].firstTime - transition, minStart));
      }

      for (let i = 0; i < focusGroups.length; i++) {
        const start = starts[i];
        const isLast = i === focusGroups.length - 1;
        const end = isLast
          ? Math.max(last.time + holdDuration, start + transition)
          : starts[i + 1];
        if (end - start <= 0.01) continue;

        const fg = focusGroups[i];
        const center: NormalizedPoint = {
          x: (fg.minX + fg.maxX) / 2,
          y: (fg.minY + fg.maxY) / 2,
        };

        segPlanned.push({
          id: `auto-zoom-${seq++}`,
          startTime: start,
          endTime: end,
          scale: zoomScale,
          focus: constrainPoint(center, safeInset),
          origin: 'automatic',
          paceMode: 'hold',
          easing,
          enterDuration: transition,
          exitDuration: isLast ? transition : 0,
        });
      }

      const lastAdded = segPlanned[segPlanned.length - 1];
      earliestNextStart = lastAdded ? lastAdded.endTime + lastAdded.exitDuration : last.time;
    }

    // 3. Extend automatic holds through continuous pointer activity
    const extended = extendAutomaticHoldsThroughPointerActivity(
      segPlanned,
      clicks,
      seg.events,
      activityIdleGap,
      settleHold
    );

    // 4. Merge connected automatic envelopes into single continuous camera controllers
    const merged = mergeConnectedAutomaticEnvelopes(extended);

    // 5. Clamp strictly to retained segment bounds
    for (const clip of merged) {
      const startTime = Math.max(clip.startTime, seg.outputStart);
      const endTime = Math.min(clip.endTime, seg.outputEnd);
      if (endTime <= startTime + 0.01) continue;
      const duration = endTime - startTime;
      const enterDuration = Math.min(clip.enterDuration, duration);
      const exitDuration = Math.min(clip.exitDuration, Math.max(seg.outputEnd - endTime, 0));

      allClips.push({
        ...clip,
        startTime: Number(startTime.toFixed(3)),
        endTime: Number(endTime.toFixed(3)),
        enterDuration: Number(enterDuration.toFixed(3)),
        exitDuration: Number(exitDuration.toFixed(3)),
      });
    }
  }

  return allClips;
}
