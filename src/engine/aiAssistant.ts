import { extractAudioForAsr, isTauriEnvironment } from '../bridge/nativeBridge';
import { parseSrtToSubtitles } from '../core/srt';
import { getTotalOutputDuration } from '../core/timelineMap';
import type { ProjectState, SubtitleCue } from '../core/types';

export interface AiProviderConfig {
  baseUrl: string;
  apiKey: string;
  chatModel: string;
  whisperModel: string;
}

const STORAGE_KEY = 'dogsc_ai_provider_v3';

export function loadAiProviderConfig(): AiProviderConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return {
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        chatModel: 'gpt-4o-mini',
        whisperModel: 'whisper-1',
        ...JSON.parse(raw),
      };
    }
  } catch {
    // ignore
  }
  return {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    chatModel: 'gpt-4o-mini',
    whisperModel: 'whisper-1',
  };
}

export function saveAiProviderConfig(cfg: AiProviderConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore
  }
}

export type AiToolExecutor = (toolName: string, args: Record<string, unknown>) => string;

const DOGSC_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'split_at_playhead',
      description: 'Split the main video track segment at the current playhead time.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'regenerate_auto_zoom',
      description: 'Re-plan spring auto-zoom animations from recorded mouse click events.',
      parameters: {
        type: 'object',
        properties: {
          scale: { type: 'number', description: 'Zoom scale between 1.2 and 2.4, default 1.55' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_screen_3d',
      description: 'Insert a 3D dynamic perspective camera motion clip at the current playhead.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_html_motion',
      description: 'Insert an editable HTML motion overlay at the current playhead.',
      parameters: {
        type: 'object',
        properties: {
          templateId: {
            type: 'string',
            enum: ['step-badge', 'callout-pill', 'lower-third', 'key-shortcut'],
          },
        },
        required: ['templateId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_blur_mask',
      description: 'Add a blur or spotlight mask at the current playhead.',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['blur', 'spotlight'] },
        },
        required: ['mode'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_appearance',
      description: 'Update DogSC canvas appearance properties.',
      parameters: {
        type: 'object',
        properties: {
          aspectRatio: { type: 'string', enum: ['16:9', '9:16', '1:1', '4:3'] },
          backgroundKind: {
            type: 'string',
            enum: [
              'fluid-ocean',
              'warm-sand',
              'graphite-studio',
              'aurora-mist',
              'sunset-terracotta',
              'solid',
            ],
          },
          padding: { type: 'number' },
          cornerRadius: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_performance_preset',
      description: 'Switch Windows performance preset.',
      parameters: {
        type: 'object',
        properties: {
          preset: { type: 'string', enum: ['eco', 'balanced', 'max'] },
        },
        required: ['preset'],
      },
    },
  },
];

export async function runRealAiEdit(
  config: AiProviderConfig,
  userPrompt: string,
  project: ProjectState,
  currentTime: number,
  executeTool: AiToolExecutor
): Promise<{ reply: string; executedSummaries: string[] }> {
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const totalDur = getTotalOutputDuration(project.segments);

  const systemPrompt = [
    '你是 DogSC Windows 11 录屏剪辑软件内置的 AI 剪辑助手。',
    '请根据当前工程状态和用户指令，直接调用合适的工具执行剪辑操作，并用简明中文回复结果。',
    `当前工程状态：名称="${project.name}"，总时长=${totalDur.toFixed(2)}s，播放头=${currentTime.toFixed(2)}s，片段数=${project.segments.length}，缩放段=${project.zoomClips.length}，3D运镜=${project.screen3DClips.length}，动效=${project.htmlMotions.length}，字幕=${project.subtitles.length}，画布比例=${project.appearance.aspectRatio}。`,
  ].join('\n');

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.apiKey.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: config.chatModel,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      tools: DOGSC_TOOLS,
      tool_choice: 'auto',
      temperature: 0.2,
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`API 请求失败 (${resp.status}): ${errText.slice(0, 180) || resp.statusText}`);
  }

  const data = await resp.json();
  const choice = data?.choices?.[0]?.message;
  const executedSummaries: string[] = [];

  if (Array.isArray(choice?.tool_calls)) {
    for (const tc of choice.tool_calls) {
      const fnName = tc?.function?.name;
      if (!fnName) continue;
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {
        parsedArgs = {};
      }
      const summary = executeTool(fnName, parsedArgs);
      executedSummaries.push(summary);
    }
  }

  const replyText =
    typeof choice?.content === 'string' && choice.content.trim().length > 0
      ? choice.content.trim()
      : executedSummaries.length > 0
        ? `已执行 ${executedSummaries.length} 项剪辑操作，随时可按 Ctrl+Z 撤销。`
        : '模型未返回可执行操作。';

  return { reply: replyText, executedSummaries };
}

export async function transcribeVideoWithWhisper(
  config: AiProviderConfig,
  videoPath: string
): Promise<SubtitleCue[]> {
  if (!isTauriEnvironment()) {
    throw new Error('语音转字幕需要在 Windows 11 客户端中提取本地音轨');
  }
  const base64Mp3 = await extractAudioForAsr(videoPath);
  const binStr = atob(base64Mp3);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  const audioBlob = new Blob([bytes], { type: 'audio/mpeg' });

  const form = new FormData();
  form.append('file', audioBlob, 'audio.mp3');
  form.append('model', config.whisperModel || 'whisper-1');
  form.append('response_format', 'srt');

  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/audio/transcriptions`;
  const headers: Record<string, string> = {};
  if (config.apiKey.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: form,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Whisper 转录失败 (${resp.status}): ${errText.slice(0, 180) || resp.statusText}`);
  }

  const srtText = await resp.text();
  const cues = parseSrtToSubtitles(srtText);
  if (cues.length === 0) {
    throw new Error('Whisper 未返回有效时间戳字幕');
  }
  return cues;
}
