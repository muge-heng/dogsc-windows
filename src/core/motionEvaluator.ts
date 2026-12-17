// Ported faithfully from upstream laogou717/dogsc:
// Sources/RecorderCore/ScreenMotion.swift, ZoomAnimation.swift, PointerTrack.swift

import {
  SLOW_PUSH_CURVE,
  clamp01,
  evaluateBezierY,
  evaluateZoomEasing,
  interpolateZoomScale,
} from './bezier';
import { mapPointerEventsBySegment } from './timelineMap';
import type {
  CursorAssetID,
  NormalizedPoint,
  OpeningTransitionKind,
  PointerEventRecord,
  RecordingSegment,
  ScreenMotionClip,
  ScreenMotionState,
  ZoomAnimationClip,
} from './types';

export interface EvaluatedCameraFrame {
  zoomScale: number;
  zoomFocus: NormalizedPoint;
  screen3D: ScreenMotionState;
  openingScale: number;
  openingOffsetX: number;
  openingOpacity: number;
  openingTiltY: number;
}

export interface EvaluatedCursorState {
  visible: boolean;
  position: NormalizedPoint;
  assetId: CursorAssetID;
  clickRippleProgress: number | null; // 0..1 when click ripple is active
  clickKind: 'leftClick' | 'rightClick' | null;
}

/**
 * Exact upstream formula from ScreenMotionClip.dynamicTiltDelta(for:):
 * pitch = dy * 12 (clamped +-35), yaw = -dx * 16 (clamped +-45).
 */
export function computeDynamicTiltDelta(focus: NormalizedPoint): {
  rotationX: number;
  rotationY: number;
} {
  const cx = clamp01(focus.x);
  const cy = clamp01(focus.y);
  const dx = cx - 0.5;
  const dy = cy - 0.5;
  return {
    rotationX: dy * 12,
    rotationY: -dx * 16 === 0 ? 0 : -dx * 16,
  };
}

export function evaluateCursorAtOutputTime(
  segments: RecordingSegment[],
  pointerEvents: PointerEventRecord[],
  outputTime: number,
  hideIdleCursor: boolean
): EvaluatedCursorState {
  const mappedSegments = mapPointerEventsBySegment(segments, pointerEvents);
  const activeSeg = mappedSegments.find(
    (s) => outputTime >= s.outputStart && outputTime <= s.outputEnd
  );
  if (!activeSeg || activeSeg.events.length === 0) {
    return {
      visible: false,
      position: { x: 0.5, y: 0.5 },
      assetId: 'arrow',
      clickRippleProgress: null,
      clickKind: null,
    };
  }

  const events = activeSeg.events;
  let prev = events[0];
  let next = events[events.length - 1];

  for (let i = 0; i < events.length; i++) {
    if (events[i].time <= outputTime) {
      prev = events[i];
    }
    if (events[i].time >= outputTime) {
      next = events[i];
      break;
    }
  }

  let position: NormalizedPoint = prev.location;
  if (next.time > prev.time) {
    const t = clamp01((outputTime - prev.time) / (next.time - prev.time));
    // Smooth cubic ease between samples for silky pointer glide
    const smoothT = t * t * (3 - 2 * t);
    position = {
      x: prev.location.x + (next.location.x - prev.location.x) * smoothT,
      y: prev.location.y + (next.location.y - prev.location.y) * smoothT,
    };
  }

  // Idle hide check (hide cursor if static for > 2.2s)
  let visible = true;
  if (hideIdleCursor && outputTime - prev.time > 2.2) {
    visible = false;
  }

  // Click ripple feedback (0.45s decay)
  let clickRippleProgress: number | null = null;
  let clickKind: 'leftClick' | 'rightClick' | null = null;
  const rippleDuration = 0.45;
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev.kind === 'leftClick' || ev.kind === 'rightClick') {
      const dt = outputTime - ev.time;
      if (dt >= 0 && dt <= rippleDuration) {
        clickRippleProgress = dt / rippleDuration;
        clickKind = ev.kind;
        break;
      }
    }
  }

  return {
    visible,
    position,
    assetId: prev.cursorAssetID ?? 'arrow',
    clickRippleProgress,
    clickKind,
  };
}

export function evaluateZoomAtTime(
  zoomClips: ZoomAnimationClip[],
  outputTime: number,
  cursorPos: NormalizedPoint
): { scale: number; focus: NormalizedPoint } {
  let activeClip: ZoomAnimationClip | null = null;
  for (const clip of zoomClips) {
    if (outputTime >= clip.startTime && outputTime <= clip.endTime + clip.exitDuration) {
      activeClip = clip;
      break;
    }
  }
  if (!activeClip) {
    return { scale: 1, focus: { x: 0.5, y: 0.5 } };
  }

  const clipDur = Math.max(activeClip.endTime - activeClip.startTime, 0.05);
  let weight = 1;

  if (activeClip.paceMode === 'slowPush') {
    if (outputTime <= activeClip.endTime) {
      const raw = clamp01((outputTime - activeClip.startTime) / clipDur);
      weight = evaluateBezierY(SLOW_PUSH_CURVE, raw);
    } else if (activeClip.exitDuration > 0) {
      const outRaw = clamp01((outputTime - activeClip.endTime) / activeClip.exitDuration);
      weight = 1 - evaluateZoomEasing(activeClip.easing, outRaw, activeClip.customCurve);
    } else {
      weight = 0;
    }
  } else {
    const enterEnd = activeClip.startTime + Math.min(activeClip.enterDuration, clipDur);
    if (outputTime < enterEnd && activeClip.enterDuration > 0) {
      const inRaw = clamp01((outputTime - activeClip.startTime) / activeClip.enterDuration);
      weight = evaluateZoomEasing(activeClip.easing, inRaw, activeClip.customCurve);
    } else if (outputTime > activeClip.endTime && activeClip.exitDuration > 0) {
      const outRaw = clamp01((outputTime - activeClip.endTime) / activeClip.exitDuration);
      weight = 1 - evaluateZoomEasing(activeClip.easing, outRaw, activeClip.customCurve);
    } else if (outputTime > activeClip.endTime) {
      weight = 0;
    }
  }

  const targetFocus =
    activeClip.origin === 'automatic'
      ? {
          x: activeClip.focus.x * 0.65 + cursorPos.x * 0.35,
          y: activeClip.focus.y * 0.65 + cursorPos.y * 0.35,
        }
      : activeClip.focus;

  const scale = interpolateZoomScale(1, activeClip.scale, weight);
  const focus: NormalizedPoint = {
    x: 0.5 + (targetFocus.x - 0.5) * weight,
    y: 0.5 + (targetFocus.y - 0.5) * weight,
  };
  return { scale, focus };
}

export function evaluateScreen3DAtTime(
  clips: ScreenMotionClip[],
  outputTime: number,
  cursorPos: NormalizedPoint
): ScreenMotionState {
  const identity: ScreenMotionState = {
    position: { x: 0.5, y: 0.5 },
    scale: 1,
    rotationX: 0,
    rotationY: 0,
    rotationZ: 0,
    perspective: 0.65,
  };

  const active = clips.find(
    (c) => outputTime >= c.startTime && outputTime <= c.startTime + c.duration + c.returnDuration
  );
  if (!active) return identity;

  const endTime = active.startTime + Math.max(active.duration, 0.05);
  let weight = 1;

  if (active.paceMode === 'slowPush') {
    if (outputTime <= endTime) {
      const raw = clamp01((outputTime - active.startTime) / Math.max(active.duration, 0.05));
      weight = evaluateBezierY(SLOW_PUSH_CURVE, raw);
    } else if (active.returnDuration > 0) {
      const outRaw = clamp01((outputTime - endTime) / active.returnDuration);
      weight = 1 - evaluateZoomEasing(active.easing, outRaw);
    } else {
      weight = 0;
    }
  } else {
    const enterEnd = active.startTime + Math.min(active.leadInDuration, active.duration);
    if (outputTime < enterEnd && active.leadInDuration > 0) {
      const inRaw = clamp01((outputTime - active.startTime) / active.leadInDuration);
      weight = evaluateZoomEasing(active.easing, inRaw);
    } else if (outputTime > endTime && active.returnDuration > 0) {
      const outRaw = clamp01((outputTime - endTime) / active.returnDuration);
      weight = 1 - evaluateZoomEasing(active.easing, outRaw);
    } else if (outputTime > endTime) {
      weight = 0;
    }
  }

  let rotX = active.target.rotationX;
  let rotY = active.target.rotationY;
  const pos = active.origin === 'automatic' ? cursorPos : active.target.position;

  if (active.origin === 'automatic' && active.dynamicTilt) {
    const delta = computeDynamicTiltDelta(pos);
    rotX = Math.min(Math.max(rotX + delta.rotationX, -35), 35);
    rotY = Math.min(Math.max(rotY + delta.rotationY, -45), 45);
  }

  return {
    position: {
      x: 0.5 + (pos.x - 0.5) * weight,
      y: 0.5 + (pos.y - 0.5) * weight,
    },
    scale: interpolateZoomScale(1, active.target.scale, weight),
    rotationX: rotX * weight,
    rotationY: rotY * weight,
    rotationZ: active.target.rotationZ * weight,
    perspective: active.target.perspective,
  };
}

export function evaluateCameraFrame(
  zoomClips: ZoomAnimationClip[],
  screen3DClips: ScreenMotionClip[],
  outputTime: number,
  cursorPos: NormalizedPoint,
  openingTransition: OpeningTransitionKind,
  openingDuration: number
): EvaluatedCameraFrame {
  const zoom = evaluateZoomAtTime(zoomClips, outputTime, cursorPos);
  const screen3D = evaluateScreen3DAtTime(screen3DClips, outputTime, cursorPos);

  let openingScale = 1;
  let openingOffsetX = 0;
  let openingOpacity = 1;
  let openingTiltY = 0;

  if (openingTransition !== 'none' && outputTime < openingDuration && openingDuration > 0) {
    const t = evaluateZoomEasing('cubic', clamp01(outputTime / openingDuration));
    if (openingTransition === 'gather') {
      openingScale = 0.88 + 0.12 * t;
      openingOpacity = 0.25 + 0.75 * t;
    } else if (openingTransition === 'slide') {
      openingOffsetX = (1 - t) * 80;
      openingOpacity = 0.35 + 0.65 * t;
    } else if (openingTransition === 'light-3d') {
      openingScale = 0.92 + 0.08 * t;
      openingTiltY = (1 - t) * -14;
      openingOpacity = 0.3 + 0.7 * t;
    }
  }

  return {
    zoomScale: zoom.scale,
    zoomFocus: zoom.focus,
    screen3D,
    openingScale,
    openingOffsetX,
    openingOpacity,
    openingTiltY,
  };
}
