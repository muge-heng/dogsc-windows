import { describe, expect, it } from 'vitest';
import type { PointerEventRecord, RecordingSegment } from '../types';
import { DOGSC_TOOLS, getSpecialistGuide } from '../../engine/aiAssistant';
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
  computeZoomViewportTransform,
  evaluateAutomaticCameraFocus,
  evaluateClickRippleGeometry,
  evaluateCursorAtOutputTime,
  evaluateCursorPressScale,
  projectScreenQuad,
  evaluateScreen3DAtTime,
  evaluateZoomAtTime,
} from '../motionEvaluator';
import {
  applyPerformancePreset,
  computeEffectiveRenderParams,
  patchPerformanceConfig,
} from '../performance';
import {
  clampAudioVolume,
  deserializeProjectFromDisk,
  serializeProjectForDisk,
} from '../projectPersistence';
import { removeSilencesFromSegments } from '../silenceCut';
import {
  alignAndSplitLongSubtitles,
  findSpeechFillers,
  findSpeechRepeats,
} from '../speechAnalysis';
import { exportSubtitlesToSrt, parseSrtToSubtitles } from '../srt';
import {
  getTotalOutputDuration,
  insertFreezeFrameAtOutputTime,
  mapOutputTimeToSource,
  mapPointerEventsBySegment,
  rippleDeleteSegment,
  snapTimeToTargets,
  splitSegmentAtOutputTime,
  trimSegmentEdge,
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

  it('interpolates zoom scale linearly matching upstream ZoomInterpolator', () => {
    expect(interpolateZoomScale(1, 4, 0.5)).toBeCloseTo(2.5, 5);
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

  it('handles timeline split, ripple delete, edge trim, speed retiming, and freeze frames', () => {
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

    const trimmed = trimSegmentEdge(split, split[0].id, 'start', 1.0, 10);
    expect(trimmed[0].sourceStart).toBeCloseTo(1.0, 5);
    expect(trimmed[0].sourceDuration).toBeCloseTo(3.0, 5);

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

  it('serializes and deserializes .dogscproj.json without leaking transient URLs and clamps audio volume', () => {
    const demo = createDemoProject();
    demo.sourceVideoUrl = 'asset://localhost/test.mp4';
    demo.appearance.audioVolume = 180;
    demo.markers = [{ id: 'mk-1', time: 4.2, label: '重点演示' }];

    const json = serializeProjectForDisk(demo);
    expect(json).not.toContain('asset://localhost/test.mp4');

    const freshBase = createDemoProject();
    freshBase.name = '新打开的基础壳';
    freshBase.markers = [];
    freshBase.appearance.audioVolume = 100;

    const restored = deserializeProjectFromDisk(json, freshBase);
    expect(restored).not.toBeNull();
    expect(restored!.name).toBe(demo.name);
    expect(restored!.appearance.audioVolume).toBe(150);
    expect(restored!.markers).toHaveLength(1);
    expect(restored!.markers[0].time).toBeCloseTo(4.2, 4);

    expect(clampAudioVolume(-20)).toBe(0);
    expect(clampAudioVolume(999)).toBe(150);
    expect(clampAudioVolume(Number.NaN)).toBe(100);
    expect(deserializeProjectFromDisk('{"schemaVersion":99}', freshBase)).toBeNull();
  });

  it('cuts detected silent dead-air ranges while preserving breath padding and freeze frames', () => {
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
    let n = 1;
    const cut = removeSilencesFromSegments(
      segs,
      [{ start: 3.0, end: 5.0, duration: 2.0 }],
      0.1,
      () => `c-${n++}`
    );
    expect(cut).toHaveLength(2);
    expect(cut[0].sourceStart).toBeCloseTo(0, 3);
    expect(cut[0].sourceDuration).toBeCloseTo(3.1, 3);
    expect(cut[1].sourceStart).toBeCloseTo(4.9, 3);
    expect(cut[1].sourceDuration).toBeCloseTo(5.1, 3);
    expect(getTotalOutputDuration(cut)).toBeCloseTo(8.2, 3);
  });

  it('detects lexical repeated takes (upstream SpeechRepeatEvidence port), fillers, and splits long subtitles', () => {
    const cues = [
      { id: 'c1', startTime: 0, endTime: 2.0, primaryText: '今天我们演示一下自动运镜功能' },
      { id: 'c2', startTime: 2.2, endTime: 3.0, primaryText: '呃 那个 重新来一遍' },
      { id: 'c3', startTime: 3.2, endTime: 5.5, primaryText: '今天我们演示一下自动运镜功能，并且展示导出速度有多快，最后看下成品效果。' },
    ];
    const repeats = findSpeechRepeats(cues);
    expect(repeats.length).toBeGreaterThanOrEqual(1);
    expect(repeats[0].text).toContain('今天我们演示一下自动运镜功能');
    expect(repeats[0].firstCueIndex).toBe(0);
    expect(repeats[0].secondCueIndex).toBe(2);

    const fillers = findSpeechFillers(cues);
    expect(fillers.length).toBeGreaterThanOrEqual(1);
    expect(fillers[0].cueIndex).toBe(1);

    let seq = 1;
    const aligned = alignAndSplitLongSubtitles(cues, 18, () => `al-${seq++}`);
    expect(aligned.length).toBeGreaterThan(cues.length);
    expect(aligned.every((c) => c.primaryText.length <= 18)).toBe(true);
  });

  it('upstream 120Hz automatic camera deadzone prevents jitter on small cursor tremor', () => {
    const segs: RecordingSegment[] = [
      { id: 's1', sourceId: 'primary', label: '1', sourceStart: 0, sourceDuration: 10, playbackRate: 1 },
    ];
    const events: PointerEventRecord[] = [
      { time: 1.0, location: { x: 0.5, y: 0.5 }, kind: 'leftClick' },
      { time: 1.8, location: { x: 0.53, y: 0.48 }, kind: 'move' },
      { time: 2.2, location: { x: 0.47, y: 0.52 }, kind: 'move' },
      { time: 2.6, location: { x: 0.52, y: 0.51 }, kind: 'move' },
      { time: 3.5, location: { x: 0.88, y: 0.82 }, kind: 'move' },
      { time: 5.0, location: { x: 0.88, y: 0.82 }, kind: 'move' },
    ];
    const clip = {
      id: 'z-auto-1',
      startTime: 0.8,
      endTime: 5.0,
      scale: 1.6,
      focus: { x: 0.5, y: 0.5 },
      origin: 'automatic' as const,
      paceMode: 'hold' as const,
      easing: 'spring' as const,
      enterDuration: 0.7,
      exitDuration: 0.7,
    };
    const duringTremor = evaluateAutomaticCameraFocus(clip, 2.5, segs, events);
    expect(Math.abs(duringTremor.x - 0.5)).toBeLessThan(0.001);
    expect(Math.abs(duringTremor.y - 0.5)).toBeLessThan(0.001);

    const afterDeparture = evaluateAutomaticCameraFocus(clip, 4.8, segs, events);
    // At zoom=1.6, restAreaHalfSpan = 0.5/1.6 * (1 - 2*0.22) = 0.175 -> target (0.85 - 0.175 = 0.675)
    expect(afterDeparture.x).toBeGreaterThan(0.70);
    expect(afterDeparture.y).toBeGreaterThan(0.65);
  });

  it('upstream ZoomViewportTransform clamps edge targets without exposing black borders', () => {
    const xform = computeZoomViewportTransform(1.8, { x: 0.02, y: 0.98 }, 1);
    const maxOffset = (1.8 - 1) / 2;
    expect(Math.abs(xform.translation.x)).toBeLessThanOrEqual(maxOffset + 1e-9);
    expect(Math.abs(xform.translation.y)).toBeLessThanOrEqual(maxOffset + 1e-9);
  });

  it('exposes full 21-tool upstream DogSC AI catalog and specialist guides', () => {
    expect(DOGSC_TOOLS.length).toBeGreaterThanOrEqual(21);
    expect(getSpecialistGuide('口播剪辑').source).toBe('Skill-SpeechCut.md');
    expect(getSpecialistGuide('字幕').source).toBe('Skill-Subtitles.md');
    expect(getSpecialistGuide('动效包装').source).toBe('Skill-MotionPackaging.md');
  });

  it('matches upstream ScreenProjection.project and CursorRenderGeometry.pressScale', () => {
    // CursorRenderGeometry.pressScale: 1 at t=0, 0.82 at t=0.08, slight overshoot near release, 1 after 0.26
    expect(evaluateCursorPressScale(0)).toBeCloseTo(1, 5);
    expect(evaluateCursorPressScale(0.08)).toBeCloseTo(0.82, 5);
    expect(evaluateCursorPressScale(0.26)).toBeCloseTo(1, 5);

    // ScreenProjection.project: unrotated card returns exact rect corners; positive yaw brings right edge closer
    const flat = projectScreenQuad({ x: 100, y: 50, width: 800, height: 450 }, 0, 0, 0, 0.65);
    expect(flat.topLeft.x).toBeCloseTo(100, 5);
    expect(flat.bottomRight.x).toBeCloseTo(900, 5);
    expect(flat.bottomRight.y).toBeCloseTo(500, 5);

    const tilted = projectScreenQuad({ x: 100, y: 50, width: 800, height: 450 }, 6, -12, 0, 0.65);
    const leftHeight = tilted.bottomLeft.y - tilted.topLeft.y;
    const rightHeight = tilted.bottomRight.y - tilted.topRight.y;
    expect(rightHeight).toBeGreaterThan(leftHeight);
  });

  it('matches upstream CursorRenderGeometry.clickGeometry (.ripple) and cursor motion tilt', () => {
    const gStart = evaluateClickRippleGeometry(0, 44, 0.8, 1.0)!;
    expect(gStart.primaryDiameter).toBeCloseTo(44 * 0.45, 5);
    expect(gStart.secondaryDiameter).toBeCloseTo(44 * 0.28, 5);
    const gMid = evaluateClickRippleGeometry(0.5, 44, 0.8, 1.0)!;
    expect(gMid.secondaryDiameter).toBe(0);
    expect(gMid.primaryDiameter).toBeGreaterThan(gStart.primaryDiameter);

    const segs: RecordingSegment[] = [
      { id: 's1', sourceId: 'src', label: '1', sourceStart: 0, sourceDuration: 3, playbackRate: 1, isFreezeFrame: false },
    ];
    const events: PointerEventRecord[] = [
      { time: 0.0, kind: 'move', location: { x: 0.1, y: 0.5 } },
      { time: 0.1, kind: 'move', location: { x: 0.25, y: 0.5 } },
      { time: 0.2, kind: 'move', location: { x: 0.4, y: 0.5 } },
      { time: 0.3, kind: 'move', location: { x: 0.55, y: 0.5 } },
      { time: 0.4, kind: 'move', location: { x: 0.7, y: 0.5 } },
      { time: 0.5, kind: 'move', location: { x: 0.85, y: 0.5 } },
    ];
    const moving = evaluateCursorAtOutputTime(segs, events, 0.45, false);
    expect(Math.abs(moving.rotationRadians)).toBeGreaterThan(0.01);
  });
});
