import React, { useEffect, useRef, useState } from 'react';
import {
  getMcpStatus,
  startMcpServer,
  stopMcpServer,
  type McpServerStatus,
} from '../bridge/nativeBridge';
import {
  alignAndSplitLongSubtitles,
  findSpeechFillers,
  findSpeechRepeats,
  type SpeechFillerMatch,
  type SpeechRepeatMatch,
} from '../core/speechAnalysis';
import { exportSubtitlesToSrt, parseSrtToSubtitles } from '../core/srt';
import type { AspectRatioPreset, BackgroundStyleKind, HTMLMotionOverlay } from '../core/types';
import {
  loadAiProviderConfig,
  runRealAiEdit,
  saveAiProviderConfig,
  transcribeVideoWithWhisper,
  type AiProviderConfig,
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
  actionSummary?: string;
}

export const LeftSidebar: React.FC<LeftSidebarProps> = ({ store }) => {
  const srtInputRef = useRef<HTMLInputElement | null>(null);

  const [aiConfig, setAiConfig] = useState<AiProviderConfig>(() => loadAiProviderConfig());
  const [showAiConfig, setShowAiConfig] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [asrBusy, setAsrBusy] = useState(false);
  const [mcpStatus, setMcpStatus] = useState<McpServerStatus>({
    running: false,
    endpoint: 'http://127.0.0.1:41739/mcp',
  });

  const [aiInput, setAiInput] = useState('');
  const [aiMessages, setAiMessages] = useState<AiMessage[]>([]);
  const [repeatMatches, setRepeatMatches] = useState<SpeechRepeatMatch[]>([]);
  const [fillerMatches, setFillerMatches] = useState<SpeechFillerMatch[]>([]);
  const [speechChecked, setSpeechChecked] = useState(false);

  useEffect(() => {
    void getMcpStatus().then(setMcpStatus);
  }, []);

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

  const executeToolAction = (toolName: string, args: Record<string, unknown>): string => {
    switch (toolName) {
      case 'split_at_playhead':
        store.splitAtPlayhead();
        return '已在播放头切分主轨道';
      case 'regenerate_auto_zoom': {
        const scale = typeof args.scale === 'number' ? args.scale : 1.55;
        store.regenerateAutoZoom(scale);
        return `已按点击轨迹重新规划自动运镜 (${scale}x)`;
      }
      case 'add_screen_3d':
        store.addScreen3DAtPlayhead();
        return '已插入 3D 动态微倾运镜段';
      case 'add_html_motion': {
        const tpl = (args.templateId as HTMLMotionOverlay['templateId']) || 'step-badge';
        store.addHtmlMotion(tpl);
        return `已添加 HTML 动效 (${tpl})`;
      }
      case 'add_blur_mask': {
        const mode = args.mode === 'spotlight' ? 'spotlight' : 'blur';
        store.addMask(mode);
        return mode === 'spotlight' ? '已添加聚光遮罩' : '已添加局部柔化遮罩';
      }
      case 'update_appearance': {
        const patch: Record<string, unknown> = {};
        if (typeof args.aspectRatio === 'string') {
          patch.aspectRatio = args.aspectRatio as AspectRatioPreset;
        }
        if (typeof args.backgroundKind === 'string') {
          patch.backgroundKind = args.backgroundKind as BackgroundStyleKind;
        }
        if (typeof args.padding === 'number') patch.padding = args.padding;
        if (typeof args.cornerRadius === 'number') patch.cornerRadius = args.cornerRadius;
        store.updateAppearance(patch);
        return '已更新画布外观参数';
      }
      case 'set_performance_preset': {
        const preset =
          args.preset === 'eco' || args.preset === 'max' ? args.preset : 'balanced';
        store.selectPerformancePreset(preset);
        return `已切换性能档位 (${preset})`;
      }
      default:
        return `未识别的工具调用: ${toolName}`;
    }
  };

  const handleSendAi = async () => {
    const clean = aiInput.trim();
    if (!clean || aiBusy) return;

    const isLocalOllama = aiConfig.baseUrl.includes('localhost') || aiConfig.baseUrl.includes('127.0.0.1');
    if (!aiConfig.apiKey.trim() && !isLocalOllama) {
      setShowAiConfig(true);
      store.flashNotice('请先填写 API Key 或切换为本地 Ollama 地址');
      return;
    }

    const userMsg: AiMessage = { id: nextUid('u'), role: 'user', text: clean };
    setAiMessages((prev) => [...prev, userMsg]);
    setAiInput('');
    setAiBusy(true);

    try {
      const res = await runRealAiEdit(
        aiConfig,
        clean,
        store.project,
        store.currentTime,
        executeToolAction
      );
      setAiMessages((prev) => [
        ...prev,
        {
          id: nextUid('a'),
          role: 'assistant',
          text: res.reply,
          actionSummary:
            res.executedSummaries.length > 0 ? res.executedSummaries.join(' · ') : undefined,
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
                </>
              )}
            </div>

            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto' }}>
              {aiMessages.length === 0 ? (
                <div className="recent-empty" style={{ textAlign: 'left', lineHeight: 1.5 }}>
                  配置 OpenAI / DeepSeek / 本地 Ollama 接口后，AI 会通过真实 Function Calling 读取当前工程并直接执行剪辑，所有操作支持 Ctrl+Z 撤销。
                </div>
              ) : (
                aiMessages.map((m) => (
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
                    <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>{m.text}</div>
                    {m.actionSummary && (
                      <div
                        style={{
                          marginTop: 6,
                          padding: '4px 7px',
                          borderRadius: 6,
                          background: 'var(--bg-deep)',
                          fontSize: 11,
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {m.actionSummary}
                      </div>
                    )}
                  </div>
                ))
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
              <button type="submit" className="export-btn" disabled={aiBusy} style={{ height: 28 }}>
                发送
              </button>
            </form>
          </div>
        )}
      </div>
    </aside>
  );
};
