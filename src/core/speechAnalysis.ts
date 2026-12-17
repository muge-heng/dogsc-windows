import type { SubtitleCue } from './types';

export interface SpeechRepeatMatch {
  id: string;
  text: string;
  firstStart: number;
  firstEnd: number;
  secondStart: number;
  secondEnd: number;
  firstCueIndex: number;
  secondCueIndex: number;
}

export interface SpeechFillerMatch {
  id: string;
  cueIndex: number;
  word: string;
  start: number;
  end: number;
  context: string;
}

function isWordChar(ch: string): boolean {
  return /[\p{L}\p{N}]/u.test(ch);
}

/**
 * Direct port of upstream DogSC `SpeechRepeatEvidence.swift`:
 * Detects lexical repeated takes within a 90-second search window using
 * 4-character sliding seeds, maximal forward expansion, and CJK/ASCII length thresholds.
 */
export function findSpeechRepeats(
  cues: SubtitleCue[],
  searchWindowSec = 90
): SpeechRepeatMatch[] {
  if (cues.length === 0) return [];

  const characters: string[] = [];
  const owners: number[] = [];

  cues.forEach((cue, idx) => {
    for (const ch of cue.primaryText.toLowerCase()) {
      if (isWordChar(ch)) {
        characters.push(ch);
        owners.push(idx);
      }
    }
  });

  if (characters.length < 8) return [];

  const seeds = new Map<string, number[]>();
  const seen = new Set<string>();
  const found: SpeechRepeatMatch[] = [];

  for (let b = 0; b <= characters.length - 4; b++) {
    const seed = characters.slice(b, b + 4).join('');
    if (new Set(seed).size < 3) continue;

    const bCue = cues[owners[b]];
    const nearby = (seeds.get(seed) ?? []).filter(
      (a) => bCue.startTime - cues[owners[a]].startTime <= searchWindowSec
    );

    for (const a of nearby) {
      if (owners[a + 3] >= owners[b]) continue;
      // Only expand each maximal match once from its first in-window seed
      if (
        a > 0 &&
        b > 0 &&
        characters[a - 1] === characters[b - 1] &&
        cues[owners[b - 1]].startTime - cues[owners[a - 1]].startTime <= searchWindowSec
      ) {
        continue;
      }

      let count = 4;
      while (
        b + count < characters.length &&
        a + count < b &&
        characters[a + count] === characters[b + count]
      ) {
        count += 1;
      }

      const text = characters.slice(a, a + count).join('');
      const hasNonAscii = /[^\x00-\x7F]/.test(text);
      if (!hasNonAscii && count < 12) continue;

      const firstFrom = owners[a];
      const firstTo = owners[a + count - 1];
      const secondFrom = owners[b];
      const secondTo = owners[b + count - 1];
      const key = `${firstFrom}:${firstTo}:${secondFrom}:${secondTo}`;
      if (seen.has(key)) continue;
      seen.add(key);

      found.push({
        id: `rep-${key}`,
        text,
        firstStart: cues[firstFrom].startTime,
        firstEnd: cues[firstTo].endTime,
        secondStart: cues[secondFrom].startTime,
        secondEnd: cues[secondTo].endTime,
        firstCueIndex: firstFrom,
        secondCueIndex: secondFrom,
      });
    }

    nearby.push(b);
    seeds.set(seed, nearby);
  }

  return found.sort((x, y) => x.firstStart - y.firstStart);
}

const FILLER_REGEX = /(?:^|[\s，。！？,.!?])(呃+|嗯+|那个|就是说|然后呢|怎么说呢|um+|uh+|you know)(?=$|[\s，。！？,.!?])/gi;

export function findSpeechFillers(cues: SubtitleCue[]): SpeechFillerMatch[] {
  const results: SpeechFillerMatch[] = [];
  cues.forEach((cue, idx) => {
    FILLER_REGEX.lastIndex = 0;
    const m = FILLER_REGEX.exec(cue.primaryText);
    if (m && m[1]) {
      results.push({
        id: `fil-${idx}-${m[1]}`,
        cueIndex: idx,
        word: m[1],
        start: cue.startTime,
        end: cue.endTime,
        context: cue.primaryText,
      });
    }
  });
  return results;
}

/**
 * Port of upstream `SpeechSubtitleAlignment`:
 * Splits overly long subtitle cues along punctuation/clause boundaries and allocates
 * start/end timestamps proportionally by character weight.
 */
export function alignAndSplitLongSubtitles(
  cues: SubtitleCue[],
  maxChars = 22,
  idGen: () => string = () => `sub-${Math.random().toString(36).slice(2, 8)}`
): SubtitleCue[] {
  const out: SubtitleCue[] = [];

  for (const cue of cues) {
    const text = cue.primaryText.trim();
    if (text.length <= maxChars) {
      out.push({ ...cue });
      continue;
    }

    const rawParts = text
      .split(/(?<=[，。！？；,.!?;])\s*/)
      .map((p) => p.trim())
      .filter(Boolean);

    const chunks: string[] = [];
    for (const part of rawParts) {
      if (part.length <= maxChars) {
        if (chunks.length > 0 && chunks[chunks.length - 1].length + part.length <= maxChars) {
          chunks[chunks.length - 1] += part;
        } else {
          chunks.push(part);
        }
      } else {
        for (let i = 0; i < part.length; i += maxChars) {
          chunks.push(part.slice(i, i + maxChars));
        }
      }
    }

    const totalWeight = chunks.reduce((acc, c) => acc + Math.max(1, c.length), 0);
    const totalDur = Math.max(0.2, cue.endTime - cue.startTime);
    let cursor = cue.startTime;

    chunks.forEach((chunk, idx) => {
      const weight = Math.max(1, chunk.length) / totalWeight;
      const dur = idx === chunks.length - 1 ? cue.endTime - cursor : totalDur * weight;
      const end = Number(Math.min(cue.endTime, cursor + Math.max(0.15, dur)).toFixed(2));
      out.push({
        id: idx === 0 ? cue.id : idGen(),
        startTime: Number(cursor.toFixed(2)),
        endTime: end,
        primaryText: chunk,
        secondaryText: idx === 0 ? cue.secondaryText : undefined,
      });
      cursor = end;
    });
  }

  return out;
}
