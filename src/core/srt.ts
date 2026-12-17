import type { SubtitleCue } from './types';

function formatSrtTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)},${pad(ms, 3)}`;
}

function parseSrtTimestamp(raw: string): number {
  const m = raw.trim().match(/^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

export function exportSubtitlesToSrt(cues: SubtitleCue[]): string {
  const sorted = [...cues].sort((a, b) => a.startTime - b.startTime);
  return sorted
    .map((cue, idx) => {
      const lines = [cue.primaryText];
      if (cue.secondaryText && cue.secondaryText.trim()) {
        lines.push(cue.secondaryText.trim());
      }
      return `${idx + 1}\r\n${formatSrtTimestamp(cue.startTime)} --> ${formatSrtTimestamp(cue.endTime)}\r\n${lines.join('\r\n')}`;
    })
    .join('\r\n\r\n');
}

export function parseSrtToSubtitles(srtText: string): SubtitleCue[] {
  const normalized = srtText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx < 0) continue;
    const [startRaw, endRaw] = lines[timeLineIdx].split('-->');
    const startTime = parseSrtTimestamp(startRaw);
    const endTime = parseSrtTimestamp(endRaw);
    const textLines = lines.slice(timeLineIdx + 1);
    if (textLines.length === 0 || endTime <= startTime) continue;

    cues.push({
      id: `srt-${i + 1}-${Math.round(startTime * 1000)}`,
      startTime,
      endTime,
      primaryText: textLines[0],
      secondaryText: textLines.slice(1).join(' ') || undefined,
    });
  }
  return cues;
}
