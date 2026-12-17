import { extractAudioForAsr, isTauriEnvironment } from '../bridge/nativeBridge';
import { parseSrtToSubtitles } from '../core/srt';
import { getTotalOutputDuration } from '../core/timelineMap';
import type { ProjectState, SubtitleCue } from '../core/types';

export const DEFAULT_MAX_AGENT_ROUNDS = 800;
export const MAX_AGENT_ROUNDS_CAP = 800;

export interface AiProviderConfig {
  baseUrl: string;
  apiKey: string;
  chatModel: string;
  whisperModel: string;
  /** Maximum autonomous tool-calling rounds per user turn (default: 800) */
  maxRounds?: number;
}

export interface AiStepLog {
  tool: string;
  title: string;
  detail?: string;
  time?: number;
  readOnly: boolean;
}

export interface AiConversationTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiToolExecutionResult {
  /** JSON-serializable payload returned back to the LLM as the tool message */
  result: unknown;
  /** Human-readable step shown in the UI */
  step: AiStepLog;
}

export type AiToolExecutor = (
  toolName: string,
  args: Record<string, unknown>
) => Promise<AiToolExecutionResult> | AiToolExecutionResult;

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
        maxRounds: DEFAULT_MAX_AGENT_ROUNDS,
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
    maxRounds: DEFAULT_MAX_AGENT_ROUNDS,
  };
}

export function saveAiProviderConfig(cfg: AiProviderConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore
  }
}

/**
 * Embedded upstream DogSC specialist guides ported directly from
 * Resources/Agent/DogSC-Skill.md, Skill-SpeechCut.md, Skill-Subtitles.md, Skill-MotionPackaging.md.
 */
export function getSpecialistGuide(topic?: string): { source: string; guide: string } {
  const t = (topic || '').trim().toLowerCase();
  if (['口播', 'speech', '停顿', '去废话', '气口', '口误'].some((k) => t.includes(k))) {
    return {
      source: 'Skill-SpeechCut.md',
      guide: [
        '# DogSC 专项规范：口播智能剪辑',
        '1. 先调用 audio_analyze_edits 获取静默停顿区间、重复口误段（repeatedPhrases）与填充词（fillers），再调用 timeline_get 核对当前主轨。',
        '2. 默认保留最后一遍完整、正确、承接上下文的表达；若后一遍说错或没说完则保留前一遍。剔除废弃试说、明显口误及 >=0.35s 的非演示思考停顿。',
        '3. 纯停顿与口误通过 timeline_cut(ranges: [{start, end}]) 一次原子波纹裁剪；接话处两侧各留 0.05-0.08s 呼吸余量，避免吞字。',
        '4. 无口播的操作演示段落先结合 pointer_events 核实，避免误剪关键操作过程。剪完后调用 timeline_get 复核新成片时长。',
      ].join('\n'),
    };
  }
  if (['字幕', 'subtitle', 'caption', '双语', '断句'].some((k) => t.includes(k))) {
    return {
      source: 'Skill-Subtitles.md',
      guide: [
        '# DogSC 专项规范：字幕生成、断句与校对',
        '1. 先调用 subtitles_get 读取全部现有字幕的真实 ID、时间与正文。',
        '2. 忠实口语与最小修正原则：保留自然口语表达与原语序，仅修正同音错字、专有名词、英文大小写、数字/版本号，严禁擅自改写成书面语或删减原意。',
        '3. 只改文字或补充双语译文时，用 subtitles_update_text(cues: [{id, primaryText?, secondaryText?}])，不破坏原始起止时间。',
        '4. 长句拆分可先调 subtitles_align_split 按语意标点自动断句，或用 subtitles_set 整体重写时间轴。',
      ].join('\n'),
    };
  }
  if (['包装', '动效', '3d', '运镜', '缩放', 'motion', 'packaging'].some((k) => t.includes(k))) {
    return {
      source: 'Skill-MotionPackaging.md',
      guide: [
        '# DogSC 专项规范：动效包装与运镜编排',
        '1. 先调用 timeline_get 和 pointer_events 了解视频节奏与真实点击落点，不要盲目堆砌特效。',
        '2. 缩放运镜：使用 zoom_add(start, end, x, y, scale, transition, easing, paceMode) 围绕关键操作添加平滑弹簧缩放；相邻缩放段紧贴即可无缝衔接而不回 1x；也可用 zoom_auto_plan 基于全部点击一键重算。',
        '3. 3D 运镜：使用 motion3d_add(start, end, rotationX, rotationY, rotationZ, scale, leadIn, dynamicTilt) 在开场或重点转场处加入微倾透视（建议 rotationY ±8~14°，rotationX ±3~6°）。',
        '4. 隐私与聚焦：使用 highlight_add(start, end, x, y, width, height, mode: "blur"|"spotlight") 遮挡敏感信息或聚光高亮。',
        '5. 图文动效：使用 html_create(templateId, start, end, x, y, titleText, subtitleText, badgeText, accentColor) 添加步骤角标、提示胶囊、底部名片条或按键提示，注意避让底部字幕区 (y <= 82)。',
      ].join('\n'),
    };
  }
  return {
    source: 'DogSC-Guide.md',
    guide: [
      '# DogSC Windows 11 使用说明',
      '- 快捷键：Space 播放/暂停，Ctrl+B 播放头切分，Ctrl+Z/Ctrl+Shift+Z 撤销/重做，Ctrl+Alt+R 全局启停录制，Ctrl+Alt+M 全局打点，Alt+点击画布设定缩放焦点，Shift+点击时间轴多选编组，Ctrl+/ 查看全部快捷键。',
      '- 布局调节：拖拽左右侧栏与时间轴分隔线可自由调节视频预览区域大小，双击分隔线恢复默认。',
      '- 专项 AI 规范：可调用 app_help(topic: "口播剪辑" | "字幕" | "动效包装") 读取详细规则。',
    ].join('\n'),
  };
}

/**
 * Full 21-tool upstream-aligned DogSC Agent Tool Catalog
 * ported from Sources/DogSCAgentProtocol/AgentToolCatalog.swift.
 */
export const DOGSC_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'app_help',
      description:
        'Read DogSC specialist workflow guides before complex edits. Pass topic "口播剪辑", "字幕", "动效包装", or "使用说明".',
      parameters: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: '口播剪辑 | 字幕 | 动效包装 | 使用说明' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'project_summary',
      description:
        'Get current open project title, outputDuration, playhead, clip counts, appearance overview, and source video metadata.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'timeline_get',
      description:
        'Read everything on the timeline in output seconds with real IDs: main-track segments, zooms (with zoomJoins), 3D moves, highlights/masks, HTML motions, subtitles, markers, and clip groups.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pointer_events',
      description:
        'Read recorded mouse clicks (and optionally moves) in output seconds with normalized x,y (0-1). Clicks show exact user focus targets for zoom_add.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'number', description: 'Start output time in seconds' },
          to: { type: 'number', description: 'End output time in seconds' },
          includeMoves: { type: 'boolean', description: 'Include sampled move events (default false)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'audio_analyze_edits',
      description:
        'Analyze speech repeats, filler words (from subtitles), and acoustic silent pauses (via real FFmpeg silencedetect when local video is loaded) to identify candidate cut ranges in output seconds.',
      parameters: {
        type: 'object',
        properties: {
          minSilenceSeconds: {
            type: 'number',
            description: 'Minimum silence duration in seconds (default 0.45)',
          },
          noiseDb: {
            type: 'number',
            description: 'Silence noise threshold in dB (default -34)',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'timeline_cut',
      description:
        'Ripple-cut one or more output-time ranges [{start, end}] from the main track in one undoable edit.',
      parameters: {
        type: 'object',
        properties: {
          ranges: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                start: { type: 'number' },
                end: { type: 'number' },
              },
              required: ['start', 'end'],
            },
          },
        },
        required: ['ranges'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'timeline_split',
      description: 'Split the main video segment at a specific output time (defaults to playhead).',
      parameters: {
        type: 'object',
        properties: {
          time: { type: 'number', description: 'Output time in seconds to split at' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'timeline_remove',
      description:
        'Delete clips by exact IDs (zoom, 3D, mask/highlight, HTML motion, subtitle, marker, or main segment) in one undoable step. Always read timeline_get first to get real IDs.',
      parameters: {
        type: 'object',
        properties: {
          ids: { type: 'array', items: { type: 'string' } },
        },
        required: ['ids'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'timeline_update',
      description:
        'Apply partial patches to existing timeline clips by id (supports zoom, 3D, mask, HTML motion, subtitle, or main segment playbackRate/volume/label).',
      parameters: {
        type: 'object',
        properties: {
          changes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                patch: { type: 'object' },
              },
              required: ['id', 'patch'],
            },
          },
        },
        required: ['changes'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'zoom_add',
      description:
        'Add a smooth zoom clip on the recording. x,y are normalized source focus (0-1), scale 1.1-4.0 (default 1.6), transition is enter/exit seconds (default 0.7).',
      parameters: {
        type: 'object',
        properties: {
          start: { type: 'number' },
          end: { type: 'number' },
          x: { type: 'number' },
          y: { type: 'number' },
          scale: { type: 'number' },
          transition: { type: 'number' },
          easing: { type: 'string', enum: ['spring', 'cubic', 'quintic', 'quadratic', 'linear'] },
          paceMode: { type: 'string', enum: ['hold', 'slowPush'] },
        },
        required: ['start', 'end', 'x', 'y'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'zoom_auto_plan',
      description:
        'Re-plan spring auto-zoom animations from all recorded mouse clicks using upstream DogSC spatial grouping & deadzone follow.',
      parameters: {
        type: 'object',
        properties: {
          scale: { type: 'number', description: 'Zoom scale 1.2-2.6, default 1.6' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'motion3d_add',
      description:
        'Add a 3D perspective camera move (tilt in degrees). Typical values: rotationY -14..14, rotationX -6..6, scale 1.0..1.18.',
      parameters: {
        type: 'object',
        properties: {
          start: { type: 'number' },
          end: { type: 'number' },
          rotationX: { type: 'number' },
          rotationY: { type: 'number' },
          rotationZ: { type: 'number' },
          scale: { type: 'number' },
          leadIn: { type: 'number' },
          dynamicTilt: { type: 'boolean' },
          paceMode: { type: 'string', enum: ['hold', 'slowPush'] },
        },
        required: ['start', 'end'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'highlight_add',
      description:
        'Add a spotlight (dims everything outside box) or blur (hides passwords/private info) mask. Coordinates x,y,width,height are normalized 0-1 from top-left.',
      parameters: {
        type: 'object',
        properties: {
          start: { type: 'number' },
          end: { type: 'number' },
          x: { type: 'number' },
          y: { type: 'number' },
          width: { type: 'number' },
          height: { type: 'number' },
          mode: { type: 'string', enum: ['spotlight', 'blur'] },
          strength: { type: 'number', description: '0-100, default 65' },
        },
        required: ['start', 'end', 'x', 'y', 'width', 'height', 'mode'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'html_create',
      description:
        'Create and place an editable HTML motion overlay (step-badge, callout-pill, lower-third, key-shortcut) with custom text, colors, timing, and canvas position (x,y in 0-100%).',
      parameters: {
        type: 'object',
        properties: {
          templateId: {
            type: 'string',
            enum: ['step-badge', 'callout-pill', 'lower-third', 'key-shortcut'],
          },
          start: { type: 'number' },
          end: { type: 'number' },
          x: { type: 'number', description: 'Horizontal center % (10-90)' },
          y: { type: 'number', description: 'Vertical center % (10-84 to avoid subtitles)' },
          titleText: { type: 'string' },
          subtitleText: { type: 'string' },
          badgeText: { type: 'string' },
          accentColor: { type: 'string' },
          bgColor: { type: 'string' },
          textColor: { type: 'string' },
          scale: { type: 'number', description: 'Scale % (60-160, default 100)' },
        },
        required: ['templateId', 'start', 'end', 'titleText'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'subtitles_get',
      description:
        'Get all current subtitle cues with stable IDs, output times, primaryText, secondaryText, and long-line review flags.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'subtitles_update_text',
      description:
        'Fix ASR errors (homophones, proper nouns, English casing) or add/update bilingual secondaryText translations on specific subtitle IDs without changing timestamps.',
      parameters: {
        type: 'object',
        properties: {
          cues: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                primaryText: { type: 'string' },
                secondaryText: { type: 'string' },
              },
              required: ['id'],
            },
          },
        },
        required: ['cues'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'subtitles_set',
      description:
        'Replace the full subtitle track with new cues [{start, end, primaryText, secondaryText?}].',
      parameters: {
        type: 'object',
        properties: {
          cues: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                start: { type: 'number' },
                end: { type: 'number' },
                primaryText: { type: 'string' },
                secondaryText: { type: 'string' },
              },
              required: ['start', 'end', 'primaryText'],
            },
          },
        },
        required: ['cues'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'subtitles_align_split',
      description:
        'Automatically split overly long subtitle cues at natural Chinese/English clause boundaries proportionally by text length.',
      parameters: {
        type: 'object',
        properties: {
          maxCharsPerCue: { type: 'number', description: 'Default 22' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'settings_get',
      description:
        'Read whole-video settings as JSON: canvas aspect ratio, background, padding, cornerRadius, shadow, mockup, cursor, camera beauty, audio, openingTransition, and subtitle style.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'settings_set',
      description:
        'Update whole-video appearance settings via a partial JSON patch matching settings_get fields.',
      parameters: {
        type: 'object',
        properties: {
          patch: { type: 'object' },
        },
        required: ['patch'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_performance_preset',
      description: 'Switch Windows performance preset (eco / balanced / max).',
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

const UPSTREAM_SYSTEM_PROMPT = [
  '你是 DogSC Windows 11（丝滑录屏）内置的专业 AI 剪辑代理，拥有与原版 Mac DogSC 一致的完整工具集。',
  '你可以通过多轮工具调用先查看工程、时间轴、点击轨迹、语音停顿与字幕，再精准规划并执行剪辑、运镜、3D 透视、隐私遮罩、图文动效、双语字幕校对与全片视觉包装。',
  '',
  '## 工作原则（遵循原版 DogSC-Skill.md）',
  '1. **先查后改**：复杂任务先调用 `project_summary`、`timeline_get`、`subtitles_get`、`pointer_events` 或 `audio_analyze_edits` 获取真实 ID、成片秒数和内容；不要凭空猜测时间点或 ID。',
  '2. **按需加载专项规范**：执行口播精剪、字幕校对/双语翻译、或动效/运镜包装前，可调用 `app_help(topic: "口播剪辑" | "字幕" | "动效包装")` 获取完整规则。',
  '3. **只读咨询 vs 写入编辑**：用户只问建议或排查问题时，仅调用只读查询工具回答；用户要求剪辑/修改/包装时，直接调用写入工具完成并在最后简明汇报改动范围与关键时间点。',
  '4. **坐标系与时间**：除特别说明外，时间一律为成片输出秒；`zoom_add` 与 `highlight_add` 的 `x/y/width/height` 为 `0-1`（左上角原点）；`html_create` 的 `x/y` 为画布百分比 `0-100`（底部字幕位于 y≈86-95，图文卡片请放在 y<=82 避免遮挡）。',
  '5. **复核交付**：批量修改完成后简明列出实际变更、对应时间段，提醒用户可随时 Ctrl+Z 撤销。统一用中文回复，不堆砌客套话。',
].join('\n');

interface OpenAIChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

/**
 * Compact older verbose tool outputs during long multi-round agent sessions
 * (up to 800 rounds) while preserving the system prompt, user intent, and the
 * most recent 32 messages verbatim so the API context never overflows.
 */
export function compactMessagesForLongRun<T extends { role: string; content: string | null }>(
  messages: T[],
  keepTail = 32
): T[] {
  if (messages.length <= keepTail + 4) return messages;
  const cutoff = messages.length - keepTail;
  return messages.map((msg, idx) => {
    if (idx === 0 || idx >= cutoff) return msg;
    if (msg.role === 'tool' && typeof msg.content === 'string' && msg.content.length > 320) {
      return {
        ...msg,
        content: `${msg.content.slice(0, 260)}...(compacted earlier tool output)`,
      };
    }
    return msg;
  });
}

export async function runRealAiEdit(
  config: AiProviderConfig,
  userPrompt: string,
  getProject: () => ProjectState,
  currentTime: number,
  executeTool: AiToolExecutor,
  history: AiConversationTurn[] = [],
  onStep?: (step: AiStepLog) => void,
  options?: {
    signal?: AbortSignal;
    onRoundChange?: (round: number, maxRounds: number) => void;
  }
): Promise<{ reply: string; steps: AiStepLog[]; aborted?: boolean; roundsUsed: number }> {
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const initialProject = getProject();
  const totalDur = getTotalOutputDuration(initialProject.segments);

  const contextHeader = [
    UPSTREAM_SYSTEM_PROMPT,
    '',
    `[当前工程快照] 名称="${initialProject.name}" | 总时长=${totalDur.toFixed(2)}s | 播放头=${currentTime.toFixed(2)}s | 主轨片段=${initialProject.segments.length} | 缩放段=${initialProject.zoomClips.length} | 3D运镜=${initialProject.screen3DClips.length} | 遮罩=${initialProject.masks.length} | 动效=${initialProject.htmlMotions.length} | 字幕=${initialProject.subtitles.length} | 鼠标事件=${initialProject.pointerEvents.length} | 画布=${initialProject.appearance.aspectRatio}`,
  ].join('\n');

  let messages: OpenAIChatMessage[] = [
    { role: 'system', content: contextHeader },
    ...history.slice(-24).map((h) => ({ role: h.role, content: h.content })),
    { role: 'user', content: userPrompt },
  ];

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.apiKey.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const allSteps: AiStepLog[] = [];
  const rawMax = Number(config.maxRounds);
  const maxRounds =
    Number.isFinite(rawMax) && rawMax >= 1
      ? Math.min(MAX_AGENT_ROUNDS_CAP, Math.floor(rawMax))
      : DEFAULT_MAX_AGENT_ROUNDS;
  let finalReply = '';
  let aborted = false;
  let roundsUsed = 0;

  for (let round = 0; round < maxRounds; round++) {
    if (options?.signal?.aborted) {
      aborted = true;
      break;
    }
    roundsUsed = round + 1;
    options?.onRoundChange?.(roundsUsed, maxRounds);

    // Compact older tool payloads on long sessions so 50-800 round runs stay within context limits
    if (messages.length > 48) {
      messages = compactMessagesForLongRun(messages, 32);
    }

    let resp: Response;
    try {
      resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        signal: options?.signal,
        body: JSON.stringify({
          model: config.chatModel,
          messages,
          tools: DOGSC_TOOLS,
          tool_choice: 'auto',
          temperature: 0.2,
        }),
      });
    } catch (err) {
      if (options?.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        aborted = true;
        break;
      }
      throw err;
    }

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`API 请求失败 (${resp.status}): ${errText.slice(0, 180) || resp.statusText}`);
    }

    const data = await resp.json();
    const choice = data?.choices?.[0]?.message;
    if (!choice) {
      throw new Error('模型未返回有效响应');
    }

    const toolCalls = Array.isArray(choice.tool_calls) ? choice.tool_calls : [];

    if (toolCalls.length === 0) {
      finalReply =
        typeof choice.content === 'string' && choice.content.trim().length > 0
          ? choice.content.trim()
          : allSteps.length > 0
            ? `已完成 ${allSteps.filter((s) => !s.readOnly).length} 项编辑操作（共 ${roundsUsed} 轮），随时可按 Ctrl+Z 撤销。`
            : '模型未返回可执行操作。';
      break;
    }

    // Append assistant tool_calls turn
    messages.push({
      role: 'assistant',
      content: typeof choice.content === 'string' ? choice.content : null,
      tool_calls: toolCalls,
    });

    // Execute every requested tool sequentially so subsequent tools see updated state
    for (const tc of toolCalls) {
      if (options?.signal?.aborted) {
        aborted = true;
        break;
      }
      const fnName = tc?.function?.name;
      const tcId = tc?.id || `tc-${round}-${allSteps.length}`;
      if (!fnName) continue;
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {
        parsedArgs = {};
      }

      let toolOutput: unknown;
      try {
        const execRes = await executeTool(fnName, parsedArgs);
        toolOutput = execRes.result;
        allSteps.push(execRes.step);
        onStep?.(execRes.step);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        toolOutput = { error: errMsg };
        const failStep: AiStepLog = {
          tool: fnName,
          title: `${fnName} 执行失败`,
          detail: errMsg,
          readOnly: true,
        };
        allSteps.push(failStep);
        onStep?.(failStep);
      }

      const serialized = JSON.stringify(toolOutput);
      messages.push({
        role: 'tool',
        tool_call_id: tcId,
        content: serialized.length > 14000 ? `${serialized.slice(0, 14000)}...(truncated)` : serialized,
      });
    }

    if (aborted) break;
  }

  if (aborted) {
    const writeCount = allSteps.filter((s) => !s.readOnly).length;
    finalReply =
      writeCount > 0
        ? `已手动停止（第 ${roundsUsed} 轮，已写入 ${writeCount} 项操作，可按 Ctrl+Z 撤销）。`
        : `已手动停止（第 ${roundsUsed} 轮）。`;
  } else if (!finalReply) {
    const writeCount = allSteps.filter((s) => !s.readOnly).length;
    finalReply =
      writeCount > 0
        ? `已达到本轮上限（${maxRounds} 轮），共完成 ${writeCount} 项剪辑操作（${allSteps.length} 步），随时可按 Ctrl+Z 撤销。`
        : `已达到本轮上限（${maxRounds} 轮），已完成工程检查。`;
  }

  return { reply: finalReply, steps: allSteps, aborted, roundsUsed };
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
