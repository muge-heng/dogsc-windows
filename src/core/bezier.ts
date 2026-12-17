// Ported 1:1 from upstream laogou717/dogsc:
// Sources/RecorderCore/ZoomAnimation.swift (ZoomBezierCurve & ZoomInterpolator.springProgress)
// Sources/RecorderCore/ProjectModel.swift (MotionStyle default spring constants)

import type { NormalizedPoint, ZoomBezierCurveData, ZoomEasingPreset } from './types';

export const UPSTREAM_MOTION_DEFAULTS = {
  screenSpringMass: 2.4,
  screenSpringStiffness: 210,
  screenSpringDamping: 42,
  cursorSpringMass: 2.8,
  cursorSpringStiffness: 450,
  cursorSpringDamping: 66,
  defaultZoomTransitionDuration: 0.7,
  defaultZoomScale: 1.6,
} as const;

export const ZOOM_BEZIER_PRESETS: Record<
  Exclude<ZoomEasingPreset, 'spring' | 'custom'>,
  ZoomBezierCurveData
> = {
  linear: { x1: 0, y1: 0, x2: 1, y2: 1 },
  quadratic: { x1: 0.45, y1: 0, x2: 0.55, y2: 1 },
  cubic: { x1: 0.65, y1: 0, x2: 0.35, y2: 1 },
  quintic: { x1: 0.82, y1: 0, x2: 0.18, y2: 1 },
};

export const SLOW_PUSH_CURVE: ZoomBezierCurveData = {
  x1: 0.28,
  y1: 0.08,
  x2: 0.72,
  y2: 0.92,
};

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(Math.max(v, 0), 1);
}

export function bezierPoint(curve: ZoomBezierCurveData, parameter: number): NormalizedPoint {
  const t = clamp01(parameter);
  const inv = 1 - t;
  const x =
    3 * inv * inv * t * curve.x1 +
    3 * inv * t * t * curve.x2 +
    t * t * t;
  const y =
    3 * inv * inv * t * curve.y1 +
    3 * inv * t * t * curve.y2 +
    t * t * t;
  return { x, y };
}

function xDerivative(curve: ZoomBezierCurveData, parameter: number): number {
  const t = clamp01(parameter);
  const inv = 1 - t;
  return (
    3 * inv * inv * curve.x1 +
    6 * inv * t * (curve.x2 - curve.x1) +
    3 * t * t * (1 - curve.x2)
  );
}

/**
 * Exact Newton-Raphson (7 steps) + bisection fallback (18 steps) solver
 * matching upstream ZoomBezierCurve.value(at:).
 */
export function evaluateBezierY(curve: ZoomBezierCurveData, normalizedTime: number): number {
  const targetX = clamp01(normalizedTime);
  if (targetX <= 0) return 0;
  if (targetX >= 1) return 1;

  let parameter = targetX;
  for (let i = 0; i < 7; i++) {
    const pt = bezierPoint(curve, parameter);
    const err = pt.x - targetX;
    if (Math.abs(err) < 0.00001) return pt.y;
    const deriv = xDerivative(curve, parameter);
    if (Math.abs(deriv) < 0.00001) break;
    const next = parameter - err / deriv;
    if (next < 0 || next > 1) break;
    parameter = next;
  }

  let lower = 0;
  let upper = 1;
  parameter = targetX;
  for (let i = 0; i < 18; i++) {
    const pt = bezierPoint(curve, parameter);
    if (Math.abs(pt.x - targetX) < 0.00001) return pt.y;
    if (pt.x < targetX) {
      lower = parameter;
    } else {
      upper = parameter;
    }
    parameter = (lower + upper) / 2;
  }
  return bezierPoint(curve, parameter).y;
}

/**
 * Exact 1:1 port of upstream ZoomInterpolator.springProgress(_:mass:stiffness:damping:).
 * Uses DogSC's default MotionStyle spring (mass=2.4, stiffness=210, damping=42, duration=0.72).
 */
export function evaluateSpringEase(
  normalizedTime: number,
  mass: number = UPSTREAM_MOTION_DEFAULTS.screenSpringMass,
  stiffness: number = UPSTREAM_MOTION_DEFAULTS.screenSpringStiffness,
  damping: number = UPSTREAM_MOTION_DEFAULTS.screenSpringDamping
): number {
  const t = clamp01(normalizedTime);
  if (t <= 0) return 0;
  if (t >= 1) return 1;

  const safeMass = Math.max(mass, 0.01);
  const safeStiffness = Math.max(stiffness, 0.01);
  const safeDamping = Math.max(damping, 0.01);
  const omega0 = Math.sqrt(safeStiffness / safeMass);
  const zeta = Math.min(safeDamping / (2 * Math.sqrt(safeStiffness * safeMass)), 0.9999);
  const omegaD = omega0 * Math.sqrt(Math.max(1 - zeta * zeta, 1e-12));
  const duration = 0.72;

  const response = (seconds: number) => {
    const envelope = Math.exp(-zeta * omega0 * seconds);
    const oscillation =
      Math.cos(omegaD * seconds) + ((zeta * omega0) / omegaD) * Math.sin(omegaD * seconds);
    return 1 - envelope * oscillation;
  };

  const denom = response(duration);
  if (Math.abs(denom) < 1e-9) return t;
  return clamp01(response(t * duration) / denom);
}

export function evaluateZoomEasing(
  preset: ZoomEasingPreset,
  normalizedTime: number,
  customCurve?: ZoomBezierCurveData
): number {
  const t = clamp01(normalizedTime);
  if (preset === 'spring') {
    return evaluateSpringEase(t);
  }
  if (preset === 'custom' && customCurve) {
    return evaluateBezierY(customCurve, t);
  }
  const curve =
    preset === 'custom'
      ? ZOOM_BEZIER_PRESETS.cubic
      : ZOOM_BEZIER_PRESETS[preset];
  return evaluateBezierY(curve, t);
}

/**
 * Linear interpolation matching upstream ZoomInterpolator.interpolate(_:_:_:).
 */
export function interpolateZoomScale(fromScale: number, toScale: number, progress: number): number {
  const p = clamp01(progress);
  return fromScale + (toScale - fromScale) * p;
}
