// Ported faithfully from upstream laogou717/dogsc:
// Sources/RecorderCore/TimelineMap.swift & ProjectTimelineEditing.swift

import type {
  PointerEventRecord,
  RecordingSegment,
  ResolvedRecordingSegment,
} from './types';

export interface TimelineMappedPointerSegment {
  segmentId: string;
  sourceId: string;
  outputStart: number;
  outputEnd: number;
  events: PointerEventRecord[];
}

export function resolveTimelineSegments(segments: RecordingSegment[]): ResolvedRecordingSegment[] {
  let cursor = 0;
  return segments.map((seg) => {
    const rate = Number.isFinite(seg.playbackRate) && seg.playbackRate > 0 ? seg.playbackRate : 1;
    const srcDur = Math.max(seg.sourceDuration, 0.05);
    const outputDuration = seg.isFreezeFrame ? srcDur : srcDur / rate;
    const resolved: ResolvedRecordingSegment = {
      ...seg,
      playbackRate: rate,
      sourceDuration: srcDur,
      sourceEnd: seg.sourceStart + srcDur,
      outputStart: cursor,
      outputDuration,
      outputEnd: cursor + outputDuration,
    };
    cursor += outputDuration;
    return resolved;
  });
}

export function getTotalOutputDuration(segments: RecordingSegment[]): number {
  const resolved = resolveTimelineSegments(segments);
  return resolved.length > 0 ? resolved[resolved.length - 1].outputEnd : 0;
}

export function mapOutputTimeToSource(
  segments: RecordingSegment[],
  outputTime: number
): { segment: ResolvedRecordingSegment; sourceTime: number; segmentIndex: number } | null {
  const resolved = resolveTimelineSegments(segments);
  if (resolved.length === 0) return null;
  const clamped = Math.max(0, Math.min(outputTime, resolved[resolved.length - 1].outputEnd));
  for (let i = 0; i < resolved.length; i++) {
    const seg = resolved[i];
    const isLast = i === resolved.length - 1;
    if (clamped >= seg.outputStart && (clamped < seg.outputEnd || isLast)) {
      if (seg.isFreezeFrame) {
        return {
          segment: seg,
          sourceTime: seg.freezeSourceTime ?? seg.sourceStart,
          segmentIndex: i,
        };
      }
      const localOut = clamped - seg.outputStart;
      const sourceTime = Math.min(seg.sourceStart + localOut * seg.playbackRate, seg.sourceEnd);
      return { segment: seg, sourceTime, segmentIndex: i };
    }
  }
  return null;
}

/**
 * Pointer events are kept grouped per segment across cuts so cursor interpolation
 * never travels across a deleted cut interval (matching upstream TimelineMap).
 */
export function mapPointerEventsBySegment(
  segments: RecordingSegment[],
  pointerEvents: PointerEventRecord[]
): TimelineMappedPointerSegment[] {
  const resolved = resolveTimelineSegments(segments);
  const sorted = [...pointerEvents].sort((a, b) => a.time - b.time);

  return resolved.map((seg) => {
    if (seg.isFreezeFrame) {
      return {
        segmentId: seg.id,
        sourceId: seg.sourceId,
        outputStart: seg.outputStart,
        outputEnd: seg.outputEnd,
        events: [],
      };
    }
    const mapped: PointerEventRecord[] = [];
    for (const ev of sorted) {
      if (ev.time >= seg.sourceStart && ev.time <= seg.sourceEnd) {
        const mappedTime = seg.outputStart + (ev.time - seg.sourceStart) / seg.playbackRate;
        mapped.push({
          ...ev,
          time: mappedTime,
        });
      }
    }
    return {
      segmentId: seg.id,
      sourceId: seg.sourceId,
      outputStart: seg.outputStart,
      outputEnd: seg.outputEnd,
      events: mapped,
    };
  });
}

export function splitSegmentAtOutputTime(
  segments: RecordingSegment[],
  outputTime: number,
  makeId: () => string
): RecordingSegment[] {
  const hit = mapOutputTimeToSource(segments, outputTime);
  if (!hit) return segments;

  const { segment, sourceTime, segmentIndex } = hit;
  const minPiece = 0.15;
  if (segment.isFreezeFrame) return segments;

  const leftDur = sourceTime - segment.sourceStart;
  const rightDur = segment.sourceEnd - sourceTime;
  if (leftDur < minPiece || rightDur < minPiece) return segments;

  const left: RecordingSegment = {
    ...segment,
    sourceDuration: leftDur,
  };
  const right: RecordingSegment = {
    ...segment,
    id: makeId(),
    label: `第 ${segments.length + 1} 段`,
    sourceStart: sourceTime,
    sourceDuration: rightDur,
  };

  const next = [...segments];
  next.splice(segmentIndex, 1, left, right);
  return renumberSegmentLabels(next);
}

export function rippleDeleteSegment(
  segments: RecordingSegment[],
  segmentId: string
): RecordingSegment[] {
  if (segments.length <= 1) return segments;
  const filtered = segments.filter((s) => s.id !== segmentId);
  if (filtered.length === 0) return segments;
  return renumberSegmentLabels(filtered);
}

export function insertFreezeFrameAtOutputTime(
  segments: RecordingSegment[],
  outputTime: number,
  freezeDuration: number,
  makeId: () => string
): RecordingSegment[] {
  const hit = mapOutputTimeToSource(segments, outputTime);
  if (!hit) return segments;
  const { segment, sourceTime, segmentIndex } = hit;

  const freezeSeg: RecordingSegment = {
    id: makeId(),
    sourceId: segment.sourceId,
    label: '定格帧',
    sourceStart: sourceTime,
    sourceDuration: Math.max(freezeDuration, 0.5),
    playbackRate: 1,
    isFreezeFrame: true,
    freezeSourceTime: sourceTime,
    crop: segment.crop,
  };

  if (segment.isFreezeFrame) {
    const next = [...segments];
    next.splice(segmentIndex + 1, 0, freezeSeg);
    return next;
  }

  const leftDur = sourceTime - segment.sourceStart;
  const rightDur = segment.sourceEnd - sourceTime;
  const next = [...segments];

  if (leftDur >= 0.12 && rightDur >= 0.12) {
    const left: RecordingSegment = { ...segment, sourceDuration: leftDur };
    const right: RecordingSegment = {
      ...segment,
      id: makeId(),
      sourceStart: sourceTime,
      sourceDuration: rightDur,
    };
    next.splice(segmentIndex, 1, left, freezeSeg, right);
  } else if (leftDur < 0.12) {
    next.splice(segmentIndex, 0, freezeSeg);
  } else {
    next.splice(segmentIndex + 1, 0, freezeSeg);
  }
  return renumberSegmentLabels(next);
}

export function trimSegmentEdge(
  segments: RecordingSegment[],
  segmentId: string,
  edge: 'start' | 'end',
  deltaOutputSeconds: number,
  maxSourceDuration: number
): RecordingSegment[] {
  return segments.map((seg) => {
    if (seg.id !== segmentId) return seg;
    if (seg.isFreezeFrame) {
      const nextDur = Math.max(0.3, seg.sourceDuration + (edge === 'end' ? deltaOutputSeconds : -deltaOutputSeconds));
      return { ...seg, sourceDuration: nextDur };
    }
    const deltaSource = deltaOutputSeconds * seg.playbackRate;
    const minSource = 0.2;
    if (edge === 'start') {
      const nextStart = Math.max(0, Math.min(seg.sourceStart + deltaSource, seg.sourceStart + seg.sourceDuration - minSource));
      const diff = nextStart - seg.sourceStart;
      return {
        ...seg,
        sourceStart: nextStart,
        sourceDuration: Math.max(minSource, seg.sourceDuration - diff),
      };
    } else {
      const maxEnd = Math.max(maxSourceDuration, seg.sourceStart + seg.sourceDuration);
      const nextEnd = Math.min(maxEnd, Math.max(seg.sourceStart + minSource, seg.sourceStart + seg.sourceDuration + deltaSource));
      return {
        ...seg,
        sourceDuration: Math.max(minSource, nextEnd - seg.sourceStart),
      };
    }
  });
}

export function snapTimeToTargets(
  candidate: number,
  targets: number[],
  thresholdSeconds: number
): number {
  let best = candidate;
  let bestDist = thresholdSeconds;
  for (const t of targets) {
    const d = Math.abs(candidate - t);
    if (d <= bestDist) {
      bestDist = d;
      best = t;
    }
  }
  return best;
}

function renumberSegmentLabels(segments: RecordingSegment[]): RecordingSegment[] {
  let count = 0;
  return segments.map((s) => {
    if (s.isFreezeFrame) return { ...s, label: '定格帧' };
    count += 1;
    return { ...s, label: `第 ${count} 段` };
  });
}
