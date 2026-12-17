import type { ProjectState } from './types';

export interface PersistedProjectPayload {
  schemaVersion: 1;
  savedAt: number;
  name: string;
  segments: ProjectState['segments'];
  zoomClips: ProjectState['zoomClips'];
  screen3DClips: ProjectState['screen3DClips'];
  subtitles: ProjectState['subtitles'];
  htmlMotions: ProjectState['htmlMotions'];
  masks: ProjectState['masks'];
  markers: ProjectState['markers'];
  clipGroups?: ProjectState['clipGroups'];
  appearance: ProjectState['appearance'];
}

export function clampAudioVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 100;
  return Math.max(0, Math.min(150, Math.round(volume)));
}

export function serializeProjectForDisk(project: ProjectState): string {
  const safeAppearance = {
    ...project.appearance,
    audioVolume: clampAudioVolume(project.appearance.audioVolume),
  };
  // Never persist ephemeral blob: URLs
  if (safeAppearance.wallpaperUrl && safeAppearance.wallpaperUrl.startsWith('blob:')) {
    safeAppearance.wallpaperUrl = null;
  }

  const payload: PersistedProjectPayload = {
    schemaVersion: 1,
    savedAt: Date.now(),
    name: project.name,
    segments: project.segments,
    zoomClips: project.zoomClips,
    screen3DClips: project.screen3DClips,
    subtitles: project.subtitles,
    htmlMotions: project.htmlMotions,
    masks: project.masks,
    markers: project.markers,
    clipGroups: project.clipGroups ?? [],
    appearance: safeAppearance,
  };
  return JSON.stringify(payload, null, 2);
}

export function deserializeProjectFromDisk(
  rawJson: string,
  base: ProjectState
): ProjectState | null {
  try {
    const parsed = JSON.parse(rawJson) as Partial<PersistedProjectPayload>;
    if (!parsed || parsed.schemaVersion !== 1) return null;
    if (!Array.isArray(parsed.segments) || parsed.segments.length === 0) return null;

    return {
      ...base,
      name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name : base.name,
      segments: parsed.segments,
      zoomClips: Array.isArray(parsed.zoomClips) ? parsed.zoomClips : base.zoomClips,
      screen3DClips: Array.isArray(parsed.screen3DClips)
        ? parsed.screen3DClips
        : base.screen3DClips,
      subtitles: Array.isArray(parsed.subtitles) ? parsed.subtitles : base.subtitles,
      htmlMotions: Array.isArray(parsed.htmlMotions) ? parsed.htmlMotions : base.htmlMotions,
      masks: Array.isArray(parsed.masks) ? parsed.masks : base.masks,
      markers:
        Array.isArray(parsed.markers) && parsed.markers.length > 0
          ? parsed.markers
          : base.markers,
      clipGroups: Array.isArray(parsed.clipGroups) ? parsed.clipGroups : base.clipGroups ?? [],
      appearance: {
        ...base.appearance,
        ...(parsed.appearance ?? {}),
        audioVolume: clampAudioVolume(
          parsed.appearance?.audioVolume ?? base.appearance.audioVolume
        ),
      },
    };
  } catch {
    return null;
  }
}
