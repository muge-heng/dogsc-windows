import React, { useEffect, useRef, useState } from 'react';
import {
  detectAudioSilences,
  getMcpStatus,
  startMcpServer,
  stopMcpServer,
  type McpServerStatus,
} from '../bridge/nativeBridge';
import { getTotalOutputDuration, mapPointerEventsBySegment } from '../core/timelineMap';
import {
  alignAndSplitLongSubtitles,
  findSpeechFillers,
  findSpeechRepeats,
  type SpeechFillerMatch,
  type SpeechRepeatMatch,
} from '../core/speechAnalysis';
import { exportSubtitlesToSrt, parseSrtToSubtitles } from '../core/srt';
import type { HTMLMotionOverlay } from '../core/types';
import {
  DEFAULT_MAX_AGENT_ROUNDS,
  getSpecialistGuide,
  loadAiProviderConfig,
  runRealAiEdit,
  saveAiProviderConfig,
  transcribeVideoWithWhisper,
  type AiProviderConfig,
  type AiStepLog,
  type AiToolExecutionResult,
} from '../engine/aiAssistant';
import { nextUid, type EditorStore } from '../store/editorStore';
import { IconPlus, IconSparkles } from './Icons';

interface LeftSidebarProps {
  store: EditorStore;
}

interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  steps?: AiStepLog[];
}

export const LeftSidebar: React.FC<LeftSidebarProps> = ({ store }) => {
  const srtInputRef = useRef<HTMLInputElement | null>(null);

  const [aiConfig, setAiConfig] = useState<AiProviderConfig>(() => loadAiProviderConfig());
  const [showAiConfig, setShowAiConfig] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiRound, setAiRound] = useState(0);
  const [aiElapsedSec, setAiElapsedSec] = useState(0);
  const aiAbortRef = useRef<AbortController | null>(null);
  const [asrBusy, setAsrBusy] = useState(false);
  const [mcpStatus, setMcpStatus] = useState<McpServerStatus>({
    running: false,
    endpoint: 'http://127.0.0.1:41739/mcp',
  });

  const [aiInput, setAiInput] = useState('');
  const [aiMessages, setAiMessages] = useState<AiMessage[]>([]);
  const [liveAiSteps, setLiveAiSteps] = useState<AiStepLog[]>([]);
  const [repeatMatches, setRepeatMatches] = useState<SpeechRepeatMatch[]>([]);
  const [fillerMatches, setFillerMatches] = useState<SpeechFillerMatch[]>([]);
  const [speechChecked, setSpeechChecked] = useState(false);

  useEffect(() => {
    void getMcpStatus().then(setMcpStatus);
  }, []);

  useEffect(() => {
    if (!aiBusy) {
      setAiElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      setAiElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [aiBusy]);

  const updateAiConfig = (patch: Partial<AiProviderConfig>) => {
    setAiConfig((prev) => {
      const next = { ...prev, ...patch };
      saveAiProviderConfig(next);
      return next;
    });
  };

  const toggleMcp = async () => {
    try {
      const next = mcpStatus.running ? await stopMcpServer() : await startMcpServer();
      setMcpStatus(next);
      store.flashNotice(
        next.running ? `本地 MCP 服务已启动: ${next.endpoint}` : '本地 MCP 服务已停止'
      );
    } catch (err) {
      store.flashNotice(err instanceof Error ? err.message : '切换 MCP 服务失败');
    }
  };

  const handleImportSrt = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    file.text().then((txt) => {
      const cues = parseSrtToSubtitles(txt);
      if (cues.length > 0) {
        store.replaceSubtitles(cues);
        store.flashNotice(`已导入 ${cues.length} 条字幕`);
      } else {
        store.flashNotice('未识别到有效 SRT 字幕内容');
      }
    });
    e.target.value = '';
  };

  const handleExportSrt = () => {
    const srt = exportSubtitlesToSrt(store.project.subtitles);
    const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${store.project.name}.srt`;
    a.click();
    URL.revokeObjectURL(url);
    store.flashNotice('已导出 SRT 字幕文件');
  };

  const handleWhisperTranscribe = async () => {
    if (!store.project.sourceVideoPath) {
      store.flashNotice('请先录制或打开本地视频后再执行语音识别');
      return;
    }
    if (!aiConfig.baseUrl.trim()) {
      setShowAiConfig(true);
      store.setLeftTab('ai');
      store.flashNotice('请先在 AI 面板配置 Whisper 兼容接口地址');
      return;
    }
    setAsrBusy(true);
    try {
      const cues = await transcribeVideoWithWhisper(aiConfig, store.project.sourceVideoPath);
      store.replaceSubtitles(cues);
      store.flashNotice(`Whisper 语音识别完成，已生成 ${cues.length} 条字幕`);
    } catch (err) {
      store.flashNotice(err instanceof Error ? err.message : '语音识别失败');
    } finally {
      setAsrBusy(false);
    }
  };

  const executeToolAction = async (
    toolName: string,
    args: Record<string, unknown>
  ): Promise<AiToolExecutionResult> => {
    const proj = store.getLatestProject();
    const totalDur = getTotalOutputDuration(proj.segments);
    const num = (v: unknown, fb: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);

    switch (toolName) {
      case 'app_help': {
        const topic = typeof args.topic === 'string' ? args.topic : '';
        const res = getSpecialistGuide(topic);
        return {
          result: res,
          step: {
            tool: toolName,
            title: `读取专项规范 (${topic || '使用说明'})`,
            readOnly: true,
          },
        };
      }
      case 'project_summary': {
        return {
          result: {
            name: proj.name,
            outputDuration: Number(totalDur.toFixed(3)),
            playhead: Number(store.currentTime.toFixed(3)),
            counts: {
              segments: proj.segments.length,
              zooms: proj.zoomClips.length,
              screen3D: proj.screen3DClips.length,
              masks: proj.masks.length,
              htmlMotions: proj.htmlMotions.length,
              subtitles: proj.subtitles.length,
              markers: proj.markers.length,
              pointerEvents: proj.pointerEvents.length,
            },
            appearance: proj.appearance,
          },
          step: { tool: toolName, title: '读取了工程概览', readOnly: true },
        };
      }
      case 'timeline_get': {
        let outCursor = 0;
        const segments = proj.segments.map((s) => {
          const outDur = s.isFreezeFrame ? s.sourceDuration : s.sourceDuration / Math.max(0.25, s.playbackRate);
          const item = {
            id: s.id,
            label: s.label,
            outputStart: Number(outCursor.toFixed(3)),
            outputEnd: Number((outCursor + outDur).toFixed(3)),
            sourceStart: s.sourceStart,
            sourceDuration: s.sourceDuration,
            playbackRate: s.playbackRate,
            isFreezeFrame: Boolean(s.isFreezeFrame),
          };
          outCursor += outDur;
          return item;
        });
        const sortedZooms = [...proj.zoomClips].sort((a, b) => a.startTime - b.startTime);
        const zoomJoins = sortedZooms.slice(0, -1).map((z, i) => ({
          leftId: z.id,
          rightId: sortedZooms[i + 1].id,
          gap: Number((sortedZooms[i + 1].startTime - z.endTime).toFixed(3)),
          continuousHandoff: Math.abs(sortedZooms[i + 1].startTime - z.endTime) <= 1 / 120,
        }));
        return {
          result: {
            outputDuration: Number(totalDur.toFixed(3)),
            segments,
            zooms: sortedZooms,
            zoomJoins,
            screen3D: proj.screen3DClips,
            masks: proj.masks,
            htmlMotions: proj.htmlMotions,
            subtitles: proj.subtitles.map((c) => ({
              id: c.id,
              startTime: c.startTime,
              endTime: c.endTime,
              primaryText: c.primaryText,
              secondaryText: c.secondaryText,
            })),
            markers: proj.markers,
            clipGroups: proj.clipGroups,
          },
          step: { tool: toolName, title: '读取了完整时间轴', readOnly: true },
        };
      }
      case 'pointer_events': {
        const from = num(args.from, 0);
        const to = num(args.to, totalDur);
        const includeMoves = args.includeMoves === true;
        const mapped = mapPointerEventsBySegment(proj.segments, proj.pointerEvents).flatMap(
          (s) => s.events
        );
        const clicks = mapped
          .filter(
            (e) =>
              (e.kind === 'leftClick' || e.kind === 'rightClick') &&
              e.time >= from &&
              e.time <= to
          )
          .map((e) => ({
            time: Number(e.time.toFixed(3)),
            kind: e.kind,
            x: Number(e.location.x.toFixed(3)),
            y: Number(e.location.y.toFixed(3)),
          }));
        const moves = includeMoves
          ? mapped
              .filter((e) => e.kind === 'move' && e.time >= from && e.time <= to)
              .filter((_, i) => i % 6 === 0)
              .slice(0, 120)
              .map((e) => ({
                time: Number(e.time.toFixed(3)),
                x: Number(e.location.x.toFixed(3)),
                y: Number(e.location.y.toFixed(3)),
              }))
          : undefined;
        return {
          result: { clickCount: clicks.length, clicks, moves },
          step: {
            tool: toolName,
            title: `读取了鼠标点击轨迹 (${clicks.length} 次点击)`,
            readOnly: true,
          },
        };
      }
      case 'audio_analyze_edits': {
        const repeats = findSpeechRepeats(proj.subtitles);
        const fillers = findSpeechFillers(proj.subtitles);
        let silences: { start: number; end: number; duration: number }[] = [];
        if (proj.sourceVideoPath) {
          try {
            const minDur = num(args.minSilenceSeconds, 0.45);
            const noiseDb = num(args.noiseDb, -34);
            silences = await detectAudioSilences(proj.sourceVideoPath, noiseDb, minDur);
          } catch {
            silences = [];
          }
        }
        return {
          result: {
            outputDuration: Number(totalDur.toFixed(3)),
            silences: silences.slice(0, 60),
            repeatedPhrases: repeats,
            fillers,
          },
          step: {
            tool: toolName,
            title: `语音与静音分析 (${silences.length} 处停顿 · ${repeats.length} 处重复)`,
            readOnly: true,
          },
        };
      }
      case 'timeline_cut': {
        const rawRanges = Array.isArray(args.ranges) ? args.ranges : [];
        const ranges = rawRanges
          .map((r: Record<string, unknown>) => ({
            start: num(r?.start, -1),
            end: num(r?.end, -1),
          }))
          .filter((r) => r.start >= 0 && r.end > r.start + 0.03);
        const cutCount = store.cutOutputRanges(ranges);
        const newDur = getTotalOutputDuration(store.getLatestProject().segments);
        return {
          result: { cutCount, newOutputDuration: Number(newDur.toFixed(3)) },
          step: {
            tool: toolName,
            title: `波纹剪除了 ${cutCount} 处区间`,
            detail: `新总时长 ${newDur.toFixed(1)}s`,
            time: ranges[0]?.start,
            readOnly: false,
          },
        };
      }
      case 'timeline_split': {
        const t = num(args.time, store.currentTime);
        const ok = store.splitAtOutputTime(t);
        return {
          result: { ok, time: t },
          step: {
            tool: toolName,
            title: ok ? `在 ${t.toFixed(2)}s 切分主轨` : `无法在 ${t.toFixed(2)}s 切分`,
            time: t,
            readOnly: !ok,
          },
        };
      }
      case 'timeline_remove': {
        const ids = Array.isArray(args.ids)
          ? args.ids.filter((x): x is string => typeof x === 'string')
          : [];
        const removed = store.removeClipsByIds(ids);
        return {
          result: { removed },
          step: {
            tool: toolName,
            title: `删除了 ${removed} 个时间轴片段`,
            readOnly: false,
          },
        };
      }
      case 'timeline_update': {
        const changes = Array.isArray(args.changes) ? args.changes : [];
        let updated = 0;
        for (const ch of changes) {
          if (ch && typeof ch.id === 'string' && ch.patch && typeof ch.patch === 'object') {
            if (store.updateClipById(ch.id, ch.patch as Record<string, unknown>)) {
              updated += 1;
            }
          }
        }
        return {
          result: { updated },
          step: {
            tool: toolName,
            title: `局部更新了 ${updated} 个片段属性`,
            readOnly: false,
          },
        };
      }
      case 'zoom_add': {
        const start = Math.max(0, num(args.start, store.currentTime));
        const end = Math.max(start + 0.3, num(args.end, start + 2.2));
        const x = Math.min(Math.max(num(args.x, 0.5), 0.05), 0.95);
        const y = Math.min(Math.max(num(args.y, 0.5), 0.05), 0.95);
        const scale = Math.min(Math.max(num(args.scale, 1.6), 1.05), 4.0);
        const transition = Math.min(Math.max(num(args.transition, 0.7), 0.1), 3.0);
        const easing =
          args.easing === 'linear' ||
          args.easing === 'quadratic' ||
          args.easing === 'cubic' ||
          args.easing === 'quintic'
            ? args.easing
            : 'spring';
        const paceMode = args.paceMode === 'slowPush' ? 'slowPush' : 'hold';
        const created = store.addCustomZoomClip({
          startTime: Number(start.toFixed(3)),
          endTime: Number(end.toFixed(3)),
          scale,
          focus: { x, y },
          origin: 'manual',
          paceMode,
          easing,
          enterDuration: transition,
          exitDuration: transition,
        });
        return {
          result: created,
          step: {
            tool: toolName,
            title: `添加缩放 ${scale.toFixed(2)}x`,
            detail: `${start.toFixed(1)}s–${end.toFixed(1)}s`,
            time: start,
            readOnly: false,
          },
        };
      }
      case 'zoom_auto_plan': {
        const scale = Math.min(Math.max(num(args.scale, 1.6), 1.2), 2.8);
        store.regenerateAutoZoom(scale);
        const count = store.getLatestProject().zoomClips.length;
        return {
          result: { scale, zoomCount: count },
          step: {
            tool: toolName,
            title: `重算自动弹簧缩放 (${scale.toFixed(2)}x · ${count} 段)`,
            readOnly: false,
          },
        };
      }
      case 'motion3d_add': {
        const start = Math.max(0, num(args.start, store.currentTime));
        const end = Math.max(start + 0.4, num(args.end, start + 2.6));
        const leadIn = Math.min(Math.max(num(args.leadIn, 0.6), 0.1), 2.0);
        const created = store.addCustomScreen3DClip({
          startTime: Number(start.toFixed(3)),
          duration: Number((end - start).toFixed(3)),
          leadInDuration: leadIn,
          returnDuration: leadIn,
          origin: args.dynamicTilt === true ? 'automatic' : 'manual',
          paceMode: args.paceMode === 'slowPush' ? 'slowPush' : 'hold',
          easing: 'spring',
          dynamicTilt: args.dynamicTilt !== false,
          target: {
            position: { x: 0.5, y: 0.5 },
            scale: Math.min(Math.max(num(args.scale, 1.06), 0.8), 1.6),
            rotationX: Math.min(Math.max(num(args.rotationX, 3), -35), 35),
            rotationY: Math.min(Math.max(num(args.rotationY, -10), -45), 45),
            rotationZ: Math.min(Math.max(num(args.rotationZ, 0), -25), 25),
            perspective: 0.65,
          },
        });
        return {
          result: created,
          step: {
            tool: toolName,
            title: `添加 3D 运镜`,
            detail: `${start.toFixed(1)}s–${end.toFixed(1)}s`,
            time: start,
            readOnly: false,
          },
        };
      }
      case 'highlight_add': {
        const start = Math.max(0, num(args.start, store.currentTime));
        const end = Math.max(start + 0.3, num(args.end, start + 3.0));
        const mode = args.mode === 'spotlight' ? 'spotlight' : 'blur';
        const created = store.addCustomMask({
          mode,
          startTime: Number(start.toFixed(3)),
          endTime: Number(end.toFixed(3)),
          x: Math.min(Math.max(num(args.x, 0.2), 0), 0.9),
          y: Math.min(Math.max(num(args.y, 0.2), 0), 0.9),
          width: Math.min(Math.max(num(args.width, 0.35), 0.05), 1),
          height: Math.min(Math.max(num(args.height, 0.22), 0.05), 1),
          cornerRadius: 12,
          strength: Math.min(Math.max(num(args.strength, 65), 10), 100),
        });
        return {
          result: created,
          step: {
            tool: toolName,
            title: mode === 'spotlight' ? '添加聚光高亮遮罩' : '添加隐私柔化遮罩',
            detail: `${start.toFixed(1)}s–${end.toFixed(1)}s`,
            time: start,
            readOnly: false,
          },
        };
      }
      case 'html_create': {
        const tpl =
          args.templateId === 'callout-pill' ||
          args.templateId === 'lower-third' ||
          args.templateId === 'key-shortcut'
            ? args.templateId
            : 'step-badge';
        const start = Math.max(0, num(args.start, store.currentTime));
        const end = Math.max(start + 0.5, num(args.end, start + 3.0));
        const created = store.addCustomHtmlMotion({
          templateId: tpl,
          name: typeof args.titleText === 'string' ? args.titleText.slice(0, 16) : tpl,
          startTime: Number(start.toFixed(3)),
          endTime: Number(end.toFixed(3)),
          x: Math.min(Math.max(num(args.x, 22), 8), 92),
          y: Math.min(Math.max(num(args.y, 18), 8), 84),
          scale: Math.min(Math.max(num(args.scale, 100), 60), 160),
          rotation: 0,
          opacity: 100,
          titleText: typeof args.titleText === 'string' ? args.titleText : '重点提示',
          subtitleText: typeof args.subtitleText === 'string' ? args.subtitleText : '',
          badgeText: typeof args.badgeText === 'string' ? args.badgeText : '',
          accentColor: typeof args.accentColor === 'string' ? args.accentColor : '#C4633F',
          bgColor: typeof args.bgColor === 'string' ? args.bgColor : '#FAFAF9',
          textColor: typeof args.textColor === 'string' ? args.textColor : '#1C1C1B',
        });
        return {
          result: created,
          step: {
            tool: toolName,
            title: `添加图文动效「${created.titleText}」`,
            detail: `${start.toFixed(1)}s–${end.toFixed(1)}s`,
            time: start,
            readOnly: false,
          },
        };
      }
      case 'subtitles_get': {
        const cues = proj.subtitles.map((c) => ({
          id: c.id,
          startTime: c.startTime,
          endTime: c.endTime,
          primaryText: c.primaryText,
          secondaryText: c.secondaryText,
          tooLong: c.primaryText.length > 24,
        }));
        return {
          result: { count: cues.length, cues },
          step: {
            tool: toolName,
            title: `读取了现有字幕 (${cues.length} 条)`,
            readOnly: true,
          },
        };
      }
      case 'subtitles_update_text': {
        const updates = Array.isArray(args.cues) ? args.cues : [];
        let changed = 0;
        for (const u of updates) {
          if (!u || typeof u.id !== 'string') continue;
          const patch: Record<string, unknown> = {};
          if (typeof u.primaryText === 'string') patch.primaryText = u.primaryText;
          if (typeof u.secondaryText === 'string') patch.secondaryText = u.secondaryText;
          if (Object.keys(patch).length > 0 && store.updateClipById(u.id, patch)) {
            changed += 1;
          }
        }
        return {
          result: { updated: changed },
          step: {
            tool: toolName,
            title: `校对/翻译了 ${changed} 条字幕`,
            readOnly: false,
          },
        };
      }
      case 'subtitles_set': {
        const raw = Array.isArray(args.cues) ? args.cues : [];
        const nextCues = raw
          .map((c: Record<string, unknown>) => ({
            id: nextUid('sub'),
            startTime: Number(Math.max(0, num(c?.start, 0)).toFixed(3)),
            endTime: Number(Math.max(0.1, num(c?.end, 1)).toFixed(3)),
            primaryText: typeof c?.primaryText === 'string' ? c.primaryText : '',
            secondaryText: typeof c?.secondaryText === 'string' ? c.secondaryText : '',
          }))
          .filter((c) => c.primaryText.length > 0 && c.endTime > c.startTime);
        store.replaceSubtitles(nextCues);
        return {
          result: { count: nextCues.length },
          step: {
            tool: toolName,
            title: `重写了整条字幕轨 (${nextCues.length} 条)`,
            readOnly: false,
          },
        };
      }
      case 'subtitles_align_split': {
        const maxChars = Math.max(10, Math.min(40, num(args.maxCharsPerCue, 22)));
        const splitCues = alignAndSplitLongSubtitles(proj.subtitles, maxChars);
        store.replaceSubtitles(splitCues);
        return {
          result: { before: proj.subtitles.length, after: splitCues.length },
          step: {
            tool: toolName,
            title: `智能断句对齐 (${proj.subtitles.length} → ${splitCues.length} 条)`,
            readOnly: false,
          },
        };
      }
      case 'settings_get': {
        return {
          result: {
            appearance: proj.appearance,
            performancePreset: store.performanceConfig.preset,
          },
          step: { tool: toolName, title: '读取了全片画布与样式设置', readOnly: true },
        };
      }
      case 'settings_set': {
        const patch = args.patch && typeof args.patch === 'object' ? (args.patch as Record<string, unknown>) : {};
        const allowedKeys = new Set(Object.keys(proj.appearance));
        const filtered: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(patch)) {
          if (allowedKeys.has(k)) filtered[k] = v;
        }
        store.updateAppearance(filtered as Partial<typeof proj.appearance>);
        return {
          result: { updatedKeys: Object.keys(filtered) },
          step: {
            tool: toolName,
            title: `调整了全片设置 (${Object.keys(filtered).join(', ') || '无变更'})`,
            readOnly: false,
          },
        };
      }
      case 'set_performance_preset': {
        const preset =
          args.preset === 'eco' || args.preset === 'max' ? args.preset : 'balanced';
        store.selectPerformancePreset(preset);
        return {
          result: { preset },
          step: {
            tool: toolName,
            title: `切换性能档位 (${preset})`,
            readOnly: false,
          },
        };
      }
      default:
        return {
          result: { error: `Unknown tool: ${toolName}` },
          step: { tool: toolName, title: `未识别工具: ${toolName}`, readOnly: true },
        };
    }
  };

  const handleSendAi = async (overridePrompt?: string) => {
    const clean = (overridePrompt ?? aiInput).trim();
    if (!clean || aiBusy) return;

    const isLocalOllama =
      aiConfig.baseUrl.includes('localhost') || aiConfig.baseUrl.includes('127.0.0.1');
    if (!aiConfig.apiKey.trim() && !isLocalOllama) {
      setShowAiConfig(true);
      store.flashNotice('请先填写 API Key 或切换为本地 Ollama 地址');
      return;
    }

    const historyTurns = aiMessages.map((m) => ({ role: m.role, content: m.text }));
    const userMsg: AiMessage = { id: nextUid('u'), role: 'user', text: clean };
    setAiMessages((prev) => [...prev, userMsg]);
    if (!overridePrompt) setAiInput('');
    setLiveAiSteps([]);
    setAiRound(1);
    setAiElapsedSec(0);
    setAiBusy(true);
    const controller = new AbortController();
    aiAbortRef.current = controller;

    try {
      const res = await runRealAiEdit(
        aiConfig,
        clean,
        store.getLatestProject,
        store.currentTime,
        executeToolAction,
        historyTurns,
        (step) => setLiveAiSteps((prev) => [...prev, step]),
        {
          signal: controller.signal,
          onRoundChange: (r) => setAiRound(r),
        }
      );
      setAiMessages((prev) => [
        ...prev,
        {
          id: nextUid('a'),
          role: 'assistant',
          text: res.reply,
          steps: res.steps.length > 0 ? res.steps : undefined,
        },
      ]);
    } catch (err) {
      setAiMessages((prev) => [
        ...prev,
        {
          id: nextUid('err'),
          role: 'assistant',
          text: err instanceof Error ? err.message : '调用大模型接口失败，请检查配置',
        },
      ]);
    } finally {
      aiAbortRef.current = null;
      setLiveAiSteps([]);
      setAiRound(0);
      setAiBusy(false);
    }
  };

  const motionTemplates: { id: HTMLMotionOverlay['templateId']; title: string; badge: string }[] = [
    { id: 'step-badge', title: '01-步骤角标', badge: '01 步骤' },
    { id: 'callout-pill', title: '02-顶部提示条', badge: 'TIP 胶囊' },
    { id: 'lower-third', title: '03-底部名片条', badge: 'WIN11' },
    { id: 'key-shortcut', title: '04-按键提示', badge: 'CTRL+K' },
  ];

  return (
    <aside className="left-sidebar">
      <div className="sidebar-tabs">
        <div className="tab-strip">
          <button
            className={`tab-btn ${store.leftTab === 'assets' ? 'active' : ''}`}
            onClick={() => store.setLeftTab('assets')}
          >
            素材
          </button>
          <button
            className={`tab-btn ${store.leftTab === 'subtitles' ? 'active' : ''}`}
            onClick={() => store.setLeftTab('subtitles')}
          >
            字幕
          </button>
          <button
            className={`tab-btn ${store.leftTab === 'ai' ? 'active' : ''}`}
            onClick={() => store.setLeftTab('ai')}
          >
            AI / MCP
          </button>
        </div>
      </div>

      <div className="sidebar-scroll">
        {store.leftTab === 'assets' && (
          <>
            <div className="section-label">
              <span>原生 HTML 动效库</span>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)', fontWeight: 400 }}>
                导出时同步烧录
              </span>
            </div>
            <div className="motion-grid">
              {motionTemplates.map((tpl) => (
                <button
                  key={tpl.id}
                  className="motion-tile"
                  onClick={() => store.addHtmlMotion(tpl.id)}
                >
                  <div className="motion-tile-preview">{tpl.badge}</div>
                  <div className="motion-tile-title">{tpl.title}</div>
                </button>
              ))}
            </div>

            <div className="section-label" style={{ marginTop: 6 }}>
              <span>隐私遮罩与聚焦</span>
            </div>
            <div className="chip-row">
              <button className="chip-btn" onClick={() => store.addMask('blur')}>
                + 局部柔化遮罩
              </button>
              <button className="chip-btn" onClick={() => store.addMask('spotlight')}>
                + 聚光突出区域
              </button>
            </div>

            <div className="section-label" style={{ marginTop: 6 }}>
              <span>运镜快捷动作</span>
            </div>
            <div className="chip-row">
              <button className="chip-btn" onClick={() => store.regenerateAutoZoom(1.55)}>
                按点击轨迹重算缩放
              </button>
              <button className="chip-btn" onClick={store.addManualZoomAtPlayhead}>
                + 手动缩放段
              </button>
              <button className="chip-btn" onClick={store.addScreen3DAtPlayhead}>
                + 3D 微倾镜头
              </button>
            </div>
          </>
        )}

        {store.leftTab === 'subtitles' && (
          <>
            <div className="card-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                className="export-btn"
                style={{ width: '100%', justifyContent: 'center' }}
                disabled={asrBusy || !store.project.sourceVideoPath}
                onClick={() => void handleWhisperTranscribe()}
              >
                <IconSparkles size={13} />
                <span>{asrBusy ? '正在提取音轨并识别...' : 'Whisper 语音识别生成字幕'}</span>
              </button>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                使用 AI 面板配置的 OpenAI / Groq / SiliconFlow / 本地 Whisper 接口转录真实音轨。
              </div>
            </div>

            <div className="chip-row">
              <button
                className="chip-btn"
                disabled={store.project.subtitles.length === 0}
                onClick={() => {
                  const aligned = alignAndSplitLongSubtitles(
                    store.project.subtitles,
                    22,
                    () => nextUid('sub')
                  );
                  store.replaceSubtitles(aligned);
                  store.flashNotice(`已完成长句智能断句对齐（共 ${aligned.length} 条）`);
                }}
              >
                智能断句对齐
              </button>
              <button
                className="chip-btn"
                disabled={store.project.subtitles.length === 0}
                onClick={() => {
                  const reps = findSpeechRepeats(store.project.subtitles);
                  const fils = findSpeechFillers(store.project.subtitles);
                  setRepeatMatches(reps);
                  setFillerMatches(fils);
                  setSpeechChecked(true);
                  store.flashNotice(`检测到 ${reps.length} 处重复句 · ${fils.length} 处口癖词`);
                }}
              >
                重复/口误检测
              </button>
            </div>

            {speechChecked && (
              <div className="card-box" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="section-label">
                  <span>
                    口误审核 ({repeatMatches.length} 重复 / {fillerMatches.length} 口癖)
                  </span>
                  <button className="icon-btn" onClick={() => setSpeechChecked(false)}>
                    收起
                  </button>
                </div>
                {repeatMatches.length === 0 && fillerMatches.length === 0 ? (
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                    当前字幕中未检测到明显重录重复句或口癖词。
                  </div>
                ) : (
                  <>
                    {repeatMatches.slice(0, 6).map((m) => (
                      <div
                        key={m.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          fontSize: 11,
                        }}
                      >
                        <button
                          className="icon-btn"
                          style={{ flex: 1, justifyContent: 'flex-start', overflow: 'hidden' }}
                          onClick={() => store.setCurrentTime(m.firstStart)}
                          title={`第1次 ${m.firstStart.toFixed(1)}s / 第2次 ${m.secondStart.toFixed(1)}s`}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            重复「{m.text}」({m.firstStart.toFixed(1)}s)
                          </span>
                        </button>
                        <button
                          className="chip-btn"
                          onClick={() => {
                            store.cutSourceTimeRange(m.firstStart, m.firstEnd, '前次重复句');
                            setRepeatMatches((prev) => prev.filter((x) => x.id !== m.id));
                          }}
                        >
                          剪除前次
                        </button>
                      </div>
                    ))}
                    {fillerMatches.slice(0, 5).map((f) => (
                      <div
                        key={f.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          fontSize: 11,
                        }}
                      >
                        <button
                          className="icon-btn"
                          style={{ flex: 1, justifyContent: 'flex-start' }}
                          onClick={() => store.setCurrentTime(f.start)}
                        >
                          口癖「{f.word}」({f.start.toFixed(1)}s)
                        </button>
                        <button
                          className="chip-btn"
                          onClick={() => {
                            store.cutSourceTimeRange(f.start, f.end, `口癖「${f.word}」`);
                            setFillerMatches((prev) => prev.filter((x) => x.id !== f.id));
                          }}
                        >
                          剪除
                        </button>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}

            <div className="control-row">
              <button className="chip-btn" onClick={() => srtInputRef.current?.click()}>
                导入 SRT
              </button>
              <button className="chip-btn" onClick={handleExportSrt}>
                导出 SRT
              </button>
              <button
                className="chip-btn"
                onClick={() => {
                  const t = Number(store.currentTime.toFixed(2));
                  store.replaceSubtitles([
                    ...store.project.subtitles,
                    {
                      id: nextUid('sub'),
                      startTime: t,
                      endTime: t + 2.5,
                      primaryText: '新字幕文本',
                      secondaryText: '',
                    },
                  ]);
                }}
              >
                <IconPlus size={12} /> 新增
              </button>
              <input
                ref={srtInputRef}
                type="file"
                accept=".srt,.txt"
                style={{ display: 'none' }}
                onChange={handleImportSrt}
              />
            </div>

            {store.project.subtitles.map((cue) => {
              const active =
                store.currentTime >= cue.startTime && store.currentTime <= cue.endTime;
              return (
                <div
                  key={cue.id}
                  className={`subtitle-item ${active ? 'active' : ''}`}
                  onClick={() => {
                    store.setCurrentTime(cue.startTime + 0.05);
                    store.setSelection({ kind: 'subtitle', id: cue.id });
                  }}
                >
                  <div className="subtitle-time tabular">
                    {cue.startTime.toFixed(2)}s - {cue.endTime.toFixed(2)}s
                  </div>
                  <input
                    className="subtitle-input"
                    value={cue.primaryText}
                    onChange={(e) =>
                      store.replaceSubtitles(
                        store.project.subtitles.map((c) =>
                          c.id === cue.id ? { ...c, primaryText: e.target.value } : c
                        )
                      )
                    }
                  />
                  <input
                    className="subtitle-input secondary"
                    placeholder="双语副字幕（可选）"
                    value={cue.secondaryText ?? ''}
                    onChange={(e) =>
                      store.replaceSubtitles(
                        store.project.subtitles.map((c) =>
                          c.id === cue.id ? { ...c, secondaryText: e.target.value } : c
                        )
                      )
                    }
                  />
                </div>
              );
            })}
          </>
        )}

        {store.leftTab === 'ai' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, height: '100%' }}>
            {/* Real Local Loopback MCP Server Card */}
            <div className="card-box" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="control-row">
                <span style={{ fontWeight: 600, fontSize: 12 }}>本地 MCP 服务</span>
                <button
                  className={`switch-btn ${mcpStatus.running ? 'on' : ''}`}
                  onClick={() => void toggleMcp()}
                  aria-label="开关本地 MCP 服务"
                />
              </div>
              <div className="tabular" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                {mcpStatus.running ? `运行中 · ${mcpStatus.endpoint}` : '未启动 (127.0.0.1:41739)'}
              </div>
            </div>

            {/* Real OpenAI-Compatible API Config Card */}
            <div className="card-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="control-row">
                <span style={{ fontWeight: 600, fontSize: 12 }}>模型接口配置</span>
                <button
                  className="chip-btn"
                  onClick={() => setShowAiConfig((v) => !v)}
                >
                  {showAiConfig ? '收起' : '展开配置'}
                </button>
              </div>
              {showAiConfig && (
                <>
                  <div className="chip-row">
                    <button
                      className="chip-btn"
                      onClick={() =>
                        updateAiConfig({
                          baseUrl: 'https://api.openai.com/v1',
                          chatModel: 'gpt-4o-mini',
                          whisperModel: 'whisper-1',
                        })
                      }
                    >
                      OpenAI
                    </button>
                    <button
                      className="chip-btn"
                      onClick={() =>
                        updateAiConfig({
                          baseUrl: 'https://api.deepseek.com/v1',
                          chatModel: 'deepseek-chat',
                        })
                      }
                    >
                      DeepSeek
                    </button>
                    <button
                      className="chip-btn"
                      onClick={() =>
                        updateAiConfig({
                          baseUrl: 'http://localhost:11434/v1',
                          apiKey: '',
                          chatModel: 'qwen2.5:7b',
                        })
                      }
                    >
                      本地 Ollama
                    </button>
                  </div>
                  <input
                    className="text-field"
                    placeholder="Base URL (如 https://api.openai.com/v1)"
                    value={aiConfig.baseUrl}
                    onChange={(e) => updateAiConfig({ baseUrl: e.target.value })}
                  />
                  <input
                    className="text-field"
                    type="password"
                    placeholder="API Key (本地 Ollama 可留空)"
                    value={aiConfig.apiKey}
                    onChange={(e) => updateAiConfig({ apiKey: e.target.value })}
                  />
                  <input
                    className="text-field"
                    placeholder="对话模型 (如 gpt-4o-mini / qwen2.5:7b)"
                    value={aiConfig.chatModel}
                    onChange={(e) => updateAiConfig({ chatModel: e.target.value })}
                  />
                  <input
                    className="text-field"
                    placeholder="Whisper 模型 (如 whisper-1)"
                    value={aiConfig.whisperModel}
                    onChange={(e) => updateAiConfig({ whisperModel: e.target.value })}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>
                      最大循环轮次
                    </span>
                    <input
                      className="text-field tabular"
                      type="number"
                      min={1}
                      max={800}
                      value={aiConfig.maxRounds ?? DEFAULT_MAX_AGENT_ROUNDS}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        if (Number.isFinite(n)) {
                          updateAiConfig({ maxRounds: Math.min(800, Math.max(1, Math.floor(n))) });
                        }
                      }}
                    />
                  </div>
                </>
              )}
            </div>

            <div className="ai-quick-prompts">
              {[
                {
                  label: '口播精剪去停顿',
                  prompt: '请按口播剪辑规范分析本片的静音停顿、重复口误和口头禅，帮我波纹剪除多余气口与废话。',
                },
                {
                  label: '字幕校对+英译',
                  prompt: '请按字幕规范读取全部字幕，仅修正识别错字和专有名词并补全地道英文双语译文，长句顺手断句。',
                },
                {
                  label: '智能运镜+3D包装',
                  prompt: '请先查看时间轴和鼠标点击轨迹，为关键操作规划平滑弹簧缩放，并在开场和重点处加入微倾 3D 运镜与图文步骤提示。',
                },
                {
                  label: '切 9:16 竖屏',
                  prompt: '把当前视频包装成 9:16 竖屏风格，调整合适边距圆角与暖沙/深海背景。',
                },
              ].map((q) => (
                <button
                  key={q.label}
                  type="button"
                  className="ai-quick-chip"
                  disabled={aiBusy}
                  onClick={() => void handleSendAi(q.prompt)}
                >
                  {q.label}
                </button>
              ))}
            </div>

            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto' }}>
              {aiMessages.length === 0 && liveAiSteps.length === 0 ? (
                <div className="recent-empty" style={{ textAlign: 'left', lineHeight: 1.55 }}>
                  支持 21 项原版 DogSC 工具与多轮自主查改（时间轴/点击轨迹/静音口误分析/缩放/3D/遮罩/图文动效/双语字幕/全片设置）。所有写入均支持 Ctrl+Z 撤销。
                </div>
              ) : (
                <>
                  {aiMessages.map((m) => (
                    <div
                      key={m.id}
                      className="card-box"
                      style={{
                        background: m.role === 'user' ? 'var(--control-well)' : 'var(--panel-raised)',
                      }}
                    >
                      <div
                        style={{
                          fontSize: 10.5,
                          fontWeight: 600,
                          color: m.role === 'user' ? 'var(--text-tertiary)' : 'var(--accent)',
                          marginBottom: 4,
                        }}
                      >
                        {m.role === 'user' ? '你' : aiConfig.chatModel}
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: 'var(--text-primary)',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                        }}
                      >
                        {m.text}
                      </div>
                      {m.steps && m.steps.length > 0 && (
                        <div className="ai-step-list">
                          {m.steps.map((st, idx) => (
                            <div key={`${m.id}-s-${idx}`} className="ai-step-row">
                              <span>
                                {st.readOnly ? '· ' : '✓ '}
                                {st.title}
                                {st.detail ? ` (${st.detail})` : ''}
                              </span>
                              {typeof st.time === 'number' && (
                                <button
                                  type="button"
                                  className="ai-step-jump tabular"
                                  onClick={() => store.setCurrentTime(st.time!)}
                                >
                                  {st.time.toFixed(1)}s
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                  {aiBusy && (
                    <div className="card-box" style={{ background: 'var(--panel-raised)' }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          fontSize: 11,
                          fontWeight: 600,
                          color: 'var(--accent)',
                        }}
                      >
                        <span className="tabular">
                          多轮执行中 · 第 {aiRound}/{aiConfig.maxRounds ?? DEFAULT_MAX_AGENT_ROUNDS} 轮 · {aiElapsedSec}s
                        </span>
                        <button
                          type="button"
                          className="chip-btn"
                          style={{ padding: '1px 7px', fontSize: 10.5 }}
                          onClick={() => aiAbortRef.current?.abort()}
                        >
                          停止
                        </button>
                      </div>
                      {liveAiSteps.length > 0 && (
                        <div className="ai-step-list">
                          {liveAiSteps.map((st, idx) => (
                            <div key={`live-${idx}`} className="ai-step-row">
                              <span>
                                {st.readOnly ? '· ' : '✓ '}
                                {st.title}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendAi();
              }}
              style={{ display: 'flex', gap: 6 }}
            >
              <input
                className="text-field"
                placeholder={aiBusy ? '正在调用模型...' : '输入真实剪辑指令...'}
                disabled={aiBusy}
                value={aiInput}
                onChange={(e) => setAiInput(e.target.value)}
              />
              {aiBusy ? (
                <button
                  type="button"
                  className="chip-btn"
                  style={{ height: 28, whiteSpace: 'nowrap' }}
                  onClick={() => aiAbortRef.current?.abort()}
                >
                  停止
                </button>
              ) : (
                <button type="submit" className="export-btn" style={{ height: 28 }}>
                  发送
                </button>
              )}
            </form>
          </div>
        )}
      </div>
    </aside>
  );
};
