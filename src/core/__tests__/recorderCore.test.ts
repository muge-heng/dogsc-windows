import { describe, expect, it } from 'vitest';
import { planAutoZoomClips } from '../autoZoomPlanner';
import {
  ZOOM_BEZIER_PRESETS,
  evaluateBezierY,
  evaluateSpringEase,
  interpolateZoomScale,
} from '../bezier';
import { createDemoProject } from '../demoProject';
import {
  computeDynamicTiltDelta,
  evaluateCursorAtOutputTime,
  evaluateScreen3DAtTime,
  evaluateZoomAtTime,
} from '../motionEvaluator';
import {
  applyPerformancePreset,
  computeEffectiveRenderParams,
  patchPerformanceConfig,
} from '../performance';
import { exportSubtitlesToSrt, parseSrtToSubtitles } from '../srt';
import {
  getTotalOutputDuration,
  insertFreezeFrameAtOutputTime,
  mapOutputTimeToSource,
  mapPointerEventsBySegment,
  rippleDeleteSegment,
  snapTimeToTargets,
  splitSegmentAtOutputTime,
} from '../timelineMap';

describe('RecorderCore ported math & assertions', () => {
  it('evaluates ZoomBezierCurve endpoints and midpoint accurately', () => {
    expect(evaluateBezierY(ZOOM_BEZIER_PRESETS.linear, 0)).toBe(0);
    expect(evaluateBezierY(ZOOM_BEZIER_PRESETS.linear, 0.5)).toBeCloseTo(0.5, 4);
    expect(evaluateBezierY(ZOOM_BEZIER_PRESETS.linear, 1)).toBe(1);
    expect(evaluateBezierY(ZOOM_BEZIER_PRESETS.cubic, 0.5)).toBeCloseTo(0.5, 3);
    expect(evaluateSpringEase(0)).toBe(0);
    expect(evaluateSpringEase(1)).toBe(1);
    expect(evaluateSpringEase(0.35)).toBeGreaterThan(0.5);
  });

  it('interpolates zoom scale logarithmically', () => {
    expect(interpolateZoomScale(1, 4, 0.5)).toBeCloseTo(2, 5);
    expect(interpolateZoomScale(1, 2, 0)).toBeCloseTo(1, 5);
    expect(interpolateZoomScale(1, 2, 1)).toBeCloseTo(2, 5);
  });

  it('computes exact upstream dynamicTiltDelta bounds', () => {
    const center = computeDynamicTiltDelta({ x: 0.5, y: 0.5 });
    expect(center.rotationX).toBe(0);
    expect(center.rotationY).toBe(0);

    const topRight = computeDynamicTiltDelta({ x: 1, y: 0 });
    expect(topRight.rotationX).toBeCloseTo(-6, 5);
    expect(topRight.rotationY).toBeCloseTo(-8, 5);
  });

  it('handles timeline split, ripple delete, speed retiming, and freeze frames', () => {
    const segs = [
      {
        id: 's1',
        sourceId: 'primary',
        label: '第 1 段',
        sourceStart: 0,
        sourceDuration: 10,
        playbackRate: 1,
      },
    ];
    let counter = 1;
    const split = splitSegmentAtOutputTime(segs, 4, () => `n-${counter++}`);
    expect(split).toHaveLength(2);
    expect(getTotalOutputDuration(split)).toBeCloseTo(10, 5);

    const deleted = rippleDeleteSegment(split, split[0].id);
    expect(deleted).toHaveLength(1);
    expect(getTotalOutputDuration(deleted)).toBeCloseTo(6, 5);

    const withFreeze = insertFreezeFrameAtOutputTime(deleted, 2, 1.5, () => `f-${counter++}`);
    expect(withFreeze.some((s) => s.isFreezeFrame)).toBe(true);
    expect(getTotalOutputDuration(withFreeze)).toBeCloseTo(7.5, 5);

    const hit = mapOutputTimeToSource(withFreeze, 2.5);
    expect(hit?.segment.isFreezeFrame).toBe(true);
  });

  it('isolates pointer events per segment across cuts and drops physical stop click in AutoZoomPlanner', () => {
    const project = createDemoProject();
    const mapped = mapPointerEventsBySegment(project.segments, project.pointerEvents);
    expect(mapped).toHaveLength(4);
    // Stop click at 21.8s should be excluded so no zoom clip targets x=0.92, y=0.08
    const clips = planAutoZoomClips(project.segments, project.pointerEvents);
    expect(clips.length).toBeGreaterThanOrEqual(3);
    expect(clips.every((c) => c.focus.x < 0.85)).toBe(true);

    const cursor = evaluateCursorAtOutputTime(
      project.segments,
      project.pointerEvents,
      1.5,
      false
    );
    expect(cursor.visible).toBe(true);
    expect(cursor.clickRippleProgress).not.toBeNull();

    const zoomMid = evaluateZoomAtTime(clips, clips[0].startTime + 0.5, cursor.position);
    expect(zoomMid.scale).toBeGreaterThan(1.05);

    const s3d = evaluateScreen3DAtTime(project.screen3DClips, 13.0, cursor.position);
    expect(Math.abs(s3d.rotationY)).toBeGreaterThan(1);
  });

  it('snaps magnetic timeline targets within threshold', () => {
    expect(snapTimeToTargets(5.92, [0, 6.0, 10.5], 0.15)).toBe(6.0);
    expect(snapTimeToTargets(5.5, [0, 6.0, 10.5], 0.15)).toBe(5.5);
  });

  it('round-trips bilingual SRT subtitles', () => {
    const project = createDemoProject();
    const srt = exportSubtitlesToSrt(project.subtitles);
    const parsed = parseSrtToSubtitles(srt);
    expect(parsed).toHaveLength(project.subtitles.length);
    expect(parsed[0].primaryText).toBe(project.subtitles[0].primaryText);
    expect(parsed[0].secondaryText).toBe(project.subtitles[0].secondaryText);
  });

  it('manages performance presets, custom overrides, and idle throttling', () => {
    const eco = applyPerformancePreset('eco');
    expect(eco.captureFps).toBe(30);
    expect(eco.previewScale).toBe(0.5);

    const custom = patchPerformanceConfig(eco, { captureFps: 60 });
    expect(custom.preset).toBe('custom');

    const throttled = computeEffectiveRenderParams(eco, false, true, 1500);
    expect(throttled.shouldRender).toBe(false);
    expect(throttled.isIdleThrottled).toBe(true);

    const playing = computeEffectiveRenderParams(eco, true, true, 5000);
    expect(playing.shouldRender).toBe(true);
    expect(playing.targetFps).toBe(30);
  });
});
