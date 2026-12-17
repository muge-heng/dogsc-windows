// Ported 1:1 from upstream laogou717/dogsc:
// Sources/RecorderCore/ProjectPointerTrack.swift (120Hz spring camera focus + deadzone rest area + cursor spring)
// Sources/RecorderCore/ZoomAnimation.swift (ZoomInterpolator + ZoomViewportTransform)
// Sources/RecorderCore/ScreenMotion.swift (ScreenMotionClip.dynamicTiltDelta)

import {
  SLOW_PUSH_CURVE,
  UPSTREAM_MOTION_DEFAULTS,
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
  /** Framing progress 0..1 matching upstream ZoomSample.framingProgress */
  zoomFramingProgress: number;
  /** Safe clamped viewport translation in normalized card coordinates (ZoomViewportTransform) */
  zoomTranslation: NormalizedPoint;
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
  /** Exact upstream CursorRenderGeometry.pressScale(elapsed) */
  pressScale: number;
  /** Exact upstream PointerTrack.cursorRotationRadians (hotspot-anchored body swing) */
  rotationRadians: number;
}

export interface ClickRippleGeometryFrame {
  primaryDiameter: number;
  primaryLineWidth: number;
  primaryOpacity: number;
  primaryGlowRadius: number;
  secondaryDiameter: number;
  secondaryOpacity: number;
  secondaryGlowRadius: number;
}

/**
 * Exact 1:1 port of upstream `CursorRenderGeometry.clickGeometry(style: .ripple, ...)`
 * (`Sources/RecorderCore/CursorRenderGeometry.swift` lines 213-248).
 */
export function evaluateClickRippleGeometry(
  progress: number,
  baseHeight: number,
  opacityMultiplier = 0.8,
  scaleMultiplier = 1.0
): ClickRippleGeometryFrame | null {
  if (!Number.isFinite(progress) || progress < 0 || progress > 1 || baseHeight <= 0) {
    return null;
  }
  const userScale = Math.min(Math.max(scaleMultiplier, 0.4), 3.0);
  const userOpacity = Math.min(Math.max(opacityMultiplier, 0.05), 1.0);
  const scaledHeight = baseHeight * userScale;

  const e = 1.0 - Math.pow(1.0 - progress, 3.0);
  const primaryDiameter = scaledHeight * (0.45 + 1.45 * e);
  const primaryLineWidth = Math.max(scaledHeight * (0.075 - 0.04 * progress), 1.2);
  const primaryOpacity = Math.max(userOpacity * 0.95 * (1.0 - Math.pow(progress, 1.3)), 0);
  const primaryGlowRadius = scaledHeight * 0.1 * (1.0 - progress);

  let secondaryDiameter = 0;
  let secondaryOpacity = 0;
  let secondaryGlowRadius = 0;
  if (progress < 0.35) {
    const dotP = progress / 0.35;
    secondaryDiameter = scaledHeight * 0.28 * (1.0 - dotP);
    secondaryOpacity = Math.max(userOpacity * 0.85 * (1.0 - dotP), 0);
    secondaryGlowRadius = scaledHeight * 0.08 * (1.0 - dotP);
  }
  return {
    primaryDiameter,
    primaryLineWidth,
    primaryOpacity,
    primaryGlowRadius,
    secondaryDiameter,
    secondaryOpacity,
    secondaryGlowRadius,
  };
}

/**
 * Exact 1:1 port of upstream `PointerTrack.cursorRotationRadians` (.smooth preset, strength=2.0)
 * (`Sources/RecorderCore/PointerTrack.swift` lines 219-303).
 */
export function evaluateCursorRotationRadians(
  outputTime: number,
  currentLocation: NormalizedPoint,
  lowerEventTime: number,
  smoothSamples: TimedFocusSample[],
  fallbackLocation: NormalizedPoint,
  strength = 2.0
): number {
  const boundedStrength = Math.min(Math.max(strength, 2), 4);
  const sampleWindow = 0.08;
  const maximumDegrees = 9;
  const previousVelocityWeight = 0.38;
  const responseSpan = 0.18;

  if (smoothSamples.length === 0 || outputTime - sampleWindow * 2 < smoothSamples[0].time) {
    return 0;
  }
  const previous = interpolateTimedSamples(outputTime - sampleWindow, smoothSamples, fallbackLocation);
  const older = interpolateTimedSamples(outputTime - sampleWindow * 2, smoothSamples, fallbackLocation);

  const recentVx = (currentLocation.x - previous.x) / sampleWindow;
  const recentVy = (currentLocation.y - previous.y) / sampleWindow;
  const prevVx = (previous.x - older.x) / sampleWindow;
  const prevVy = (previous.y - older.y) / sampleWindow;

  const vx = recentVx * (1 - previousVelocityWeight) + prevVx * previousVelocityWeight;
  const vy = recentVy * (1 - previousVelocityWeight) + prevVy * previousVelocityWeight;
  const speed = Math.hypot(vx, vy);

  const responseGain = Math.max(boundedStrength, 0.25);
  const stationaryThreshold = 0.006 / responseGain;
  if (!Number.isFinite(speed) || speed <= stationaryThreshold) return 0;

  const inverseSpeed = 1 / Math.max(speed, 1e-6);
  const trailingTorque = Math.min(Math.max(((vx - vy) * inverseSpeed) / Math.SQRT2, -1), 1);
  const response = Math.min(Math.max((speed - stationaryThreshold) / (responseSpan / responseGain), 0), 1);
  const smoothResponse = response * response * (3 - 2 * response);
  const idleDecay = Math.min(Math.max(1 - Math.max(outputTime - lowerEventTime, 0) / 0.18, 0), 1);
  const amplitudeScale = 0.35 + 0.65 * boundedStrength;
  const degrees = -maximumDegrees * amplitudeScale * smoothResponse * trailingTorque * idleDecay;
  return (degrees * Math.PI) / 180;
}

/**
 * Exact 1:1 port of upstream `CursorRenderGeometry.pressScale(elapsed:)`:
 * ease-out quad down to 0.82x over 80 ms, then easeOutBack (overshoot=1.2)
 * back to 1.0x over 180 ms around the hotspot.
 */
export function evaluateCursorPressScale(elapsedSec: number): number {
  const pressInDuration = 0.08;
  const pressReleaseDuration = 0.18;
  const pressDuration = pressInDuration + pressReleaseDuration;
  const pressedScale = 0.82;
  if (!Number.isFinite(elapsedSec) || elapsedSec < 0 || elapsedSec >= pressDuration) {
    return 1;
  }
  const depth = 1 - pressedScale;
  if (elapsedSec < pressInDuration) {
    const p = elapsedSec / pressInDuration;
    const eased = 1 - (1 - p) * (1 - p);
    return 1 - depth * eased;
  }
  const p = (elapsedSec - pressInDuration) / pressReleaseDuration;
  const overshoot = 1.2;
  const q = p - 1;
  const back = 1 + (overshoot + 1) * q * q * q + overshoot * q * q;
  return pressedScale + depth * back;
}

export interface ProjectedScreenQuad {
  topLeft: { x: number; y: number };
  topRight: { x: number; y: number };
  bottomRight: { x: number; y: number };
  bottomLeft: { x: number; y: number };
  projectLocal: (dx: number, dy: number) => { x: number; y: number };
}

/**
 * Exact 1:1 port of upstream `ScreenProjection.project(rect:rotationX:rotationY:rotationZ:perspective:anchor:)`.
 * Rotates around X, then Y, then Z from z=0, with cameraDistance = maxDim * 2 / max(depth, 0.0001)
 * and denominator = max(cameraDistance - zAfterY, cameraDistance * 0.12).
 */
export function projectScreenQuad(
  rect: { x: number; y: number; width: number; height: number },
  rotationXDeg: number,
  rotationYDeg: number,
  rotationZDeg: number,
  perspective: number,
  anchor?: { x: number; y: number }
): ProjectedScreenQuad {
  const safeWidth = Math.max(rect.width, 0);
  const safeHeight = Math.max(rect.height, 0);
  const pivotX = anchor && Number.isFinite(anchor.x) ? anchor.x : rect.x + safeWidth / 2;
  const pivotY = anchor && Number.isFinite(anchor.y) ? anchor.y : rect.y + safeHeight / 2;
  const maximumDimension = Math.max(rect.width, rect.height, 1);
  // Support both upstream normalized depth (0..2, default 0.65) and legacy pixel perspective (> 2)
  const rawDepth = perspective > 2 ? (maximumDimension * 2) / perspective : perspective;
  const depth = Math.min(Math.max(Number.isFinite(rawDepth) ? rawDepth : 0.65, 0), 2);
  const cameraDistance = depth > 0 ? (maximumDimension * 2) / Math.max(depth, 0.0001) : Infinity;

  const rx = (rotationXDeg * Math.PI) / 180;
  const ry = (rotationYDeg * Math.PI) / 180;
  const rz = (rotationZDeg * Math.PI) / 180;
  const sinX = Math.sin(rx);
  const cosX = Math.cos(rx);
  const sinY = Math.sin(ry);
  const cosY = Math.cos(ry);
  const sinZ = Math.sin(rz);
  const cosZ = Math.cos(rz);

  const projectLocal = (x: number, y: number) => {
    const xAfterX = x;
    const yAfterX = y * cosX;
    const zAfterX = y * sinX;

    const xAfterY = xAfterX * cosY + zAfterX * sinY;
    const yAfterY = yAfterX;
    const zAfterY = -xAfterX * sinY + zAfterX * cosY;

    const xAfterZ = xAfterY * cosZ - yAfterY * sinZ;
    const yAfterZ = xAfterY * sinZ + yAfterY * cosZ;

    let projectionScale = 1;
    if (Number.isFinite(cameraDistance)) {
      const denominator = Math.max(cameraDistance - zAfterY, cameraDistance * 0.12);
      projectionScale = cameraDistance / denominator;
    }
    return {
      x: pivotX + xAfterZ * projectionScale,
      y: pivotY + yAfterZ * projectionScale,
    };
  };

  return {
    topLeft: projectLocal(rect.x - pivotX, rect.y - pivotY),
    topRight: projectLocal(rect.x + safeWidth - pivotX, rect.y - pivotY),
    bottomRight: projectLocal(rect.x + safeWidth - pivotX, rect.y + safeHeight - pivotY),
    bottomLeft: projectLocal(rect.x - pivotX, rect.y + safeHeight - pivotY),
    projectLocal,
  };
}

const ADJACENCY_TOLERANCE = 1 / 120;
const FRAMING_TARGET_INSET = 0.3;
const REST_AREA_INSET_RATIO = 0.22;
const SPRING_SAMPLE_INTERVAL = 1 / 120;

interface TimedFocusSample {
  time: number;
  focus: NormalizedPoint;
}

// Bounded LRU cache (8 entries) for 120Hz automatic camera focus spring trajectories
const autoCameraCache = new Map<string, TimedFocusSample[]>();
const cursorSpringCache = new Map<string, TimedFocusSample[]>();

function setLru<T>(cache: Map<string, T>, key: string, value: T, maxSize = 8) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > maxSize) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
    else break;
  }
}

function constrainPoint(pt: NormalizedPoint, inset: number): NormalizedPoint {
  const safe = Math.min(Math.max(inset, 0), 0.5);
  return {
    x: Math.min(Math.max(pt.x, safe), 1 - safe),
    y: Math.min(Math.max(pt.y, safe), 1 - safe),
  };
}

/**
 * Raw linear interpolation over recorded pointer events (matches ProjectPointerTrack.interpolatedRawPosition).
 */
function interpolatedRawPointer(
  time: number,
  events: PointerEventRecord[]
): NormalizedPoint | null {
  if (events.length === 0) return null;
  if (time <= events[0].time) return events[0].location;
  const last = events[events.length - 1];
  if (time >= last.time) return last.location;

  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  const upperIdx = Math.min(lo, events.length - 1);
  const lowerIdx = Math.max(upperIdx - 1, 0);
  const a = events[lowerIdx];
  const b = events[upperIdx];
  const dur = Math.max(b.time - a.time, 1e-9);
  const p = clamp01((time - a.time) / dur);
  return {
    x: a.location.x + (b.location.x - a.location.x) * p,
    y: a.location.y + (b.location.y - a.location.y) * p,
  };
}

function interpolateTimedSamples(
  time: number,
  samples: TimedFocusSample[],
  fallback: NormalizedPoint
): NormalizedPoint {
  if (samples.length === 0) return fallback;
  if (time <= samples[0].time) return samples[0].focus;
  const last = samples[samples.length - 1];
  if (time >= last.time) return last.focus;

  let lo = 0;
  let hi = samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  const upperIdx = Math.min(lo, samples.length - 1);
  const lowerIdx = Math.max(upperIdx - 1, 0);
  const a = samples[lowerIdx];
  const b = samples[upperIdx];
  const dur = Math.max(b.time - a.time, 1e-9);
  const p = clamp01((time - a.time) / dur);
  return {
    x: a.focus.x + (b.focus.x - a.focus.x) * p,
    y: a.focus.y + (b.focus.y - a.focus.y) * p,
  };
}

/**
 * 120Hz damped spring smoothing for cursor movement
 * (matches upstream MotionStyle: cursorSpringMass=2.8, stiffness=450, damping=66).
 */
function getSmoothedCursorSamples(
  segKey: string,
  startTime: number,
  endTime: number,
  events: PointerEventRecord[]
): TimedFocusSample[] {
  const cached = cursorSpringCache.get(segKey);
  if (cached) return cached;

  const first = interpolatedRawPointer(startTime, events) ?? events[0]?.location ?? { x: 0.5, y: 0.5 };
  const mass = UPSTREAM_MOTION_DEFAULTS.cursorSpringMass;
  const stiffness = UPSTREAM_MOTION_DEFAULTS.cursorSpringStiffness;
  const damping = UPSTREAM_MOTION_DEFAULTS.cursorSpringDamping;

  let posX = first.x;
  let posY = first.y;
  let velX = 0;
  let velY = 0;
  let t = startTime;
  const result: TimedFocusSample[] = [{ time: t, focus: { x: posX, y: posY } }];

  while (t < endTime) {
    const nextT = Math.min(t + SPRING_SAMPLE_INTERVAL, endTime);
    const dt = nextT - t;
    if (dt <= 0) break;
    const raw = interpolatedRawPointer(nextT, events);
    const targetX = raw ? raw.x : posX;
    const targetY = raw ? raw.y : posY;

    const accX = (stiffness * (targetX - posX) - damping * velX) / mass;
    const accY = (stiffness * (targetY - posY) - damping * velY) / mass;
    velX += accX * dt;
    velY += accY * dt;
    posX = clamp01(posX + velX * dt);
    posY = clamp01(posY + velY * dt);
    t = nextT;
    result.push({ time: t, focus: { x: posX, y: posY } });
  }

  setLru(cursorSpringCache, segKey, result, 8);
  return result;
}

/**
 * Exact 1:1 port of upstream ProjectPointerTrack.makeAutomaticCameraFocusSamples:
 * - Runs a 120Hz 2nd-order damped spring (mass=2.4, stiffness=210, damping=42).
 * - Uses a central rest-area deadzone (restAreaInsetRatio = 0.22):
 *   moving the mouse inside the rest box keeps the camera rock-solid with zero jitter.
 * - Only updates the affected axis target when cursor truly departs the rest area,
 *   and only after followStart = min(clip.startTime + enterDuration, clip.endTime).
 */
export function evaluateAutomaticCameraFocus(
  clip: ZoomAnimationClip,
  outputTime: number,
  segments: RecordingSegment[],
  pointerEvents: PointerEventRecord[]
): NormalizedPoint {
  const baseFocus = constrainPoint(clip.focus, 0);
  if (clip.origin !== 'automatic' || !Number.isFinite(outputTime) || clip.endTime <= clip.startTime) {
    return baseFocus;
  }

  const mappedSegments = mapPointerEventsBySegment(segments, pointerEvents);
  if (mappedSegments.length === 0) return baseFocus;

  const cacheKey = `${clip.id}|${clip.startTime.toFixed(3)}|${clip.endTime.toFixed(3)}|${clip.scale.toFixed(3)}|${baseFocus.x.toFixed(4)}|${baseFocus.y.toFixed(4)}|${clip.enterDuration.toFixed(3)}|${pointerEvents.length}|${segments.length}`;
  let samples = autoCameraCache.get(cacheKey);

  if (!samples) {
    // Resolve entry focus: anticipate the entry click inside [startTime, startTime + enterDuration]
    const activeStartSeg = mappedSegments.find(
      (s) => clip.startTime >= s.outputStart && clip.startTime <= s.outputEnd
    );
    let entryFocus = baseFocus;
    if (activeStartSeg && activeStartSeg.events.length > 0) {
      const entryEnd = Math.min(
        clip.startTime + Math.min(Math.max(clip.enterDuration, 0), clip.endTime - clip.startTime),
        activeStartSeg.outputEnd
      );
      const entryClick = activeStartSeg.events.find(
        (e) =>
          e.time >= clip.startTime &&
          e.time <= entryEnd &&
          (e.kind === 'leftClick' || e.kind === 'rightClick')
      );
      const resolved =
        entryClick?.location ?? interpolatedRawPointer(clip.startTime, activeStartSeg.events);
      if (resolved) entryFocus = constrainPoint(resolved, 0);
    }

    const visibleHalfSpan = 1 / (2 * Math.max(clip.scale, 1));
    const restAreaHalfSpan = Math.max(
      visibleHalfSpan - 2 * visibleHalfSpan * REST_AREA_INSET_RATIO,
      0.01
    );
    const clipDuration = Math.max(clip.endTime - clip.startTime, 0);
    const followStart = Math.min(
      clip.startTime + Math.min(Math.max(clip.enterDuration, 0), clipDuration),
      clip.endTime
    );

    const mass = UPSTREAM_MOTION_DEFAULTS.screenSpringMass;
    const stiffness = UPSTREAM_MOTION_DEFAULTS.screenSpringStiffness;
    const damping = UPSTREAM_MOTION_DEFAULTS.screenSpringDamping;

    let posX = entryFocus.x;
    let posY = entryFocus.y;
    let targetX = entryFocus.x;
    let targetY = entryFocus.y;
    let velX = 0;
    let velY = 0;
    let sampleTime = clip.startTime;

    samples = [{ time: sampleTime, focus: { x: posX, y: posY } }];

    while (sampleTime < clip.endTime) {
      const seg = mappedSegments.find(
        (s) => sampleTime >= s.outputStart - 1e-4 && sampleTime < s.outputEnd
      );
      const segEnd = seg ? seg.outputEnd : clip.endTime;
      const nextTime = Math.min(sampleTime + SPRING_SAMPLE_INTERVAL, clip.endTime, segEnd);
      if (nextTime <= sampleTime + 1e-9) break;

      if (nextTime >= followStart && seg && seg.events.length > 0) {
        const cursor = interpolatedRawPointer(Math.min(nextTime, seg.outputEnd - 1e-6), seg.events);
        if (cursor) {
          if (cursor.x < targetX - restAreaHalfSpan || cursor.x > targetX + restAreaHalfSpan) {
            targetX = clamp01(cursor.x);
          }
          if (cursor.y < targetY - restAreaHalfSpan || cursor.y > targetY + restAreaHalfSpan) {
            targetY = clamp01(cursor.y);
          }
        }
      }

      const dt = Math.max(nextTime - sampleTime, 0);
      const accX = (stiffness * (targetX - posX) - damping * velX) / mass;
      const accY = (stiffness * (targetY - posY) - damping * velY) / mass;
      velX += accX * dt;
      velY += accY * dt;
      posX = clamp01(posX + velX * dt);
      posY = clamp01(posY + velY * dt);
      sampleTime = nextTime;
      samples.push({ time: sampleTime, focus: { x: posX, y: posY } });
    }

    setLru(autoCameraCache, cacheKey, samples, 8);
  }

  const clampedTime = Math.min(Math.max(outputTime, clip.startTime), clip.endTime);
  return interpolateTimedSamples(clampedTime, samples, baseFocus);
}

/**
 * Exact 1:1 port of upstream ZoomViewportTransform.make(from:covering:).
 * Keeps zoomed frame inside the source bounds (no black edge leak) while smoothly
 * framing edge targets inside [0.30, 0.70] at full zoom.
 */
export function computeZoomViewportTransform(
  scale: number,
  focus: NormalizedPoint,
  framingProgress: number
): { scale: number; translation: NormalizedPoint } {
  const safeScale = Math.min(Math.max(scale, 1), 6);
  const localFocus = constrainPoint(focus, 0);
  const destination = constrainPoint(localFocus, FRAMING_TARGET_INSET);
  const progress = clamp01(framingProgress);

  const desiredX = localFocus.x + (destination.x - localFocus.x) * progress;
  const desiredY = localFocus.y + (destination.y - localFocus.y) * progress;
  const scaledX = 0.5 + safeScale * (localFocus.x - 0.5);
  const scaledY = 0.5 + safeScale * (localFocus.y - 0.5);

  // Clamp translation so transformed source [0.5 - scale/2 + tx, 0.5 + scale/2 + tx]
  // always covers [0, 1] completely (zero black border exposure on edges)
  const maxOffset = (safeScale - 1) / 2;
  const tx = Math.min(Math.max(desiredX - scaledX, -maxOffset), maxOffset);
  const ty = Math.min(Math.max(desiredY - scaledY, -maxOffset), maxOffset);

  return {
    scale: safeScale,
    translation: { x: tx, y: ty },
  };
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
      pressScale: 1,
      rotationRadians: 0,
    };
  }

  const events = activeSeg.events;
  const segKey = `${activeSeg.segmentId}|${activeSeg.outputStart.toFixed(3)}|${activeSeg.outputEnd.toFixed(3)}|${events.length}`;
  const smoothSamples = getSmoothedCursorSamples(
    segKey,
    activeSeg.outputStart,
    activeSeg.outputEnd,
    events
  );
  const position = interpolateTimedSamples(outputTime, smoothSamples, events[0].location);

  // Find latest event <= outputTime for assetId & idle check
  let prev = events[0];
  for (let i = 0; i < events.length; i++) {
    if (events[i].time <= outputTime) prev = events[i];
    else break;
  }

  let visible = true;
  // Exact upstream CursorStyle.idleDelay default = 1.2s
  if (hideIdleCursor && outputTime - prev.time > 1.2) {
    visible = false;
  }

  // Exact upstream CursorClickEffectStyle.ripple.duration = 0.36s + CursorRenderGeometry.pressScale
  let clickRippleProgress: number | null = null;
  let clickKind: 'leftClick' | 'rightClick' | null = null;
  let pressScale = 1;
  const rippleDuration = 0.36;
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev.kind === 'leftClick' || ev.kind === 'rightClick') {
      const dt = outputTime - ev.time;
      if (dt >= 0 && dt <= rippleDuration) {
        clickRippleProgress = dt / rippleDuration;
        clickKind = ev.kind;
        pressScale = evaluateCursorPressScale(dt);
        break;
      }
    }
  }

  const rotationRadians = evaluateCursorRotationRadians(
    outputTime,
    position,
    prev.time,
    smoothSamples,
    events[0].location,
    2.0
  );

  return {
    visible,
    position,
    assetId: prev.cursorAssetID ?? 'arrow',
    clickRippleProgress,
    clickKind,
    pressScale,
    rotationRadians,
  };
}

export function evaluateZoomAtTime(
  zoomClips: ZoomAnimationClip[],
  outputTime: number,
  _cursorPos: NormalizedPoint,
  segments: RecordingSegment[] = [],
  pointerEvents: PointerEventRecord[] = []
): { scale: number; focus: NormalizedPoint; framingProgress: number; translation: NormalizedPoint } {
  const ordered = [...zoomClips].sort((a, b) => a.startTime - b.startTime);
  let activeIdx = -1;
  for (let i = ordered.length - 1; i >= 0; i--) {
    const clip = ordered[i];
    if (outputTime >= clip.startTime && outputTime <= clip.endTime + clip.exitDuration) {
      activeIdx = i;
      break;
    }
  }
  if (activeIdx < 0) {
    return {
      scale: 1,
      focus: { x: 0.5, y: 0.5 },
      framingProgress: 0,
      translation: { x: 0, y: 0 },
    };
  }

  const clip = ordered[activeIdx];
  const prevClip = activeIdx > 0 ? ordered[activeIdx - 1] : null;
  const adjacentPrev =
    prevClip && Math.abs(prevClip.endTime - clip.startTime) <= ADJACENCY_TOLERANCE
      ? prevClip
      : null;

  const targetFocus =
    clip.origin === 'automatic' && segments.length > 0 && pointerEvents.length > 0
      ? evaluateAutomaticCameraFocus(clip, outputTime, segments, pointerEvents)
      : constrainPoint(clip.focus, 0);

  const clipDur = Math.max(clip.endTime - clip.startTime, 0.001);
  let zoomProgress = 1;

  if (clip.paceMode === 'slowPush' && outputTime < clip.endTime) {
    const raw = clamp01((outputTime - clip.startTime) / clipDur);
    zoomProgress = evaluateBezierY(SLOW_PUSH_CURVE, raw);
  } else {
    const reqEnter =
      adjacentPrev && clip.enterDuration <= 0.001
        ? UPSTREAM_MOTION_DEFAULTS.defaultZoomTransitionDuration
        : clip.enterDuration;
    const effEnter = Math.min(reqEnter, clipDur);
    if (effEnter > 0.001 && outputTime < clip.startTime + effEnter) {
      const inRaw = clamp01((outputTime - clip.startTime) / effEnter);
      zoomProgress = evaluateZoomEasing(clip.easing, inRaw, clip.customCurve);
    } else if (outputTime <= clip.endTime) {
      zoomProgress = 1;
    } else if (clip.exitDuration > 0.001) {
      const outRaw = clamp01((outputTime - clip.endTime) / clip.exitDuration);
      zoomProgress = 1 - evaluateZoomEasing(clip.easing, outRaw, clip.customCurve);
    } else {
      zoomProgress = 0;
    }
  }

  if (adjacentPrev && outputTime <= clip.endTime) {
    const prevFocus =
      adjacentPrev.origin === 'automatic' && segments.length > 0 && pointerEvents.length > 0
        ? evaluateAutomaticCameraFocus(adjacentPrev, adjacentPrev.endTime, segments, pointerEvents)
        : constrainPoint(adjacentPrev.focus, 0);

    const fromXform = computeZoomViewportTransform(adjacentPrev.scale, prevFocus, 1);
    const toXform = computeZoomViewportTransform(clip.scale, targetFocus, 1);
    const scale = interpolateZoomScale(fromXform.scale, toXform.scale, zoomProgress);
    const focus: NormalizedPoint = {
      x: prevFocus.x + (targetFocus.x - prevFocus.x) * zoomProgress,
      y: prevFocus.y + (targetFocus.y - prevFocus.y) * zoomProgress,
    };
    const translation: NormalizedPoint = {
      x: fromXform.translation.x + (toXform.translation.x - fromXform.translation.x) * zoomProgress,
      y: fromXform.translation.y + (toXform.translation.y - fromXform.translation.y) * zoomProgress,
    };
    return { scale, focus, framingProgress: 1, translation };
  }

  const scale = interpolateZoomScale(1, clip.scale, zoomProgress);
  const xform = computeZoomViewportTransform(scale, targetFocus, zoomProgress);
  return {
    scale: xform.scale,
    focus: targetFocus,
    framingProgress: zoomProgress,
    translation: xform.translation,
  };
}

export function evaluateScreen3DAtTime(
  clips: ScreenMotionClip[],
  outputTime: number,
  cursorPos: NormalizedPoint,
  segments: RecordingSegment[] = [],
  pointerEvents: PointerEventRecord[] = []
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
  // Exact upstream ScreenMotionClip.automaticFocusProxyClip() -> ProjectPointerTrack 120Hz spring + deadzone
  let pos = active.target.position;
  if (active.origin === 'automatic') {
    if (segments.length > 0 && pointerEvents.length > 0) {
      const proxyClip: ZoomAnimationClip = {
        id: active.id,
        startTime: active.startTime,
        endTime: active.startTime + Math.max(active.duration, 0.01),
        scale: Math.max(active.target.scale, 1.35),
        focus: active.target.position,
        origin: 'automatic',
        paceMode: active.paceMode,
        easing: active.easing,
        enterDuration: active.paceMode === 'slowPush' ? active.duration : active.leadInDuration,
        exitDuration: active.returnDuration,
      };
      pos = evaluateAutomaticCameraFocus(proxyClip, outputTime, segments, pointerEvents);
    } else {
      pos = cursorPos;
    }
  }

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
  openingDuration: number,
  segments: RecordingSegment[] = [],
  pointerEvents: PointerEventRecord[] = []
): EvaluatedCameraFrame {
  const zoom = evaluateZoomAtTime(zoomClips, outputTime, cursorPos, segments, pointerEvents);
  const screen3D = evaluateScreen3DAtTime(screen3DClips, outputTime, cursorPos, segments, pointerEvents);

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
    zoomFramingProgress: zoom.framingProgress,
    zoomTranslation: zoom.translation,
    screen3D,
    openingScale,
    openingOffsetX,
    openingOpacity,
    openingTiltY,
  };
}
