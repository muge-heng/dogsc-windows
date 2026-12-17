import React, { useRef, useState } from 'react';
import { exportSubtitlesToSrt, parseSrtToSubtitles } from '../core/srt';
import type { HTMLMotionOverlay } from '../core/types';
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
  const [aiInput, setAiInput] = useState('');
  const [aiMessages, setAiMessages] = useState<AiMessage[]>([
    {
      id: 'm1',
      role: 'assistant',
      text: '已就绪。支持本地 MCP 桥接（Claude Code / Codex / Antigravity CLI），也可直接在这里下达剪辑指令，所有修改支持顶部一步撤销。',
    },
  ]);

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

  const runAiCommand = (promptText: string) => {
    const clean = promptText.trim();
    if (!clean) return;
    const userMsg: AiMessage = { id: nextUid('u'), role: 'user', text: clean };
    let reply = '已完成指令处理，你可以随时按 Ctrl+Z 一步撤销。';
    let summary = '已更新当前工程';

    if (clean.includes('运镜') || clean.includes('缩放')) {
      store.regenerateAutoZoom(1.55);
      reply = '已根据录制光标与点击轨迹重新规划自动运镜，并自动剔除了停止录制点击。';
      summary = '运镜 · 已按点击轨迹重新生成弹簧缩放';
    } else if (clean.includes('3D') || clean.includes('3d') || clean.includes('透视')) {
      store.addScreen3DAtPlayhead();
      reply = '已在当前播放头位置添加 3D 动态透视运镜，开启了随光标微倾效果。';
      summary = '3D 运镜 · 已插入 3.6s 动态微倾镜头';
    } else if (clean.includes('动效') || clean.includes('角标') || clean.includes('标题')) {
      store.addHtmlMotion('step-badge');
      reply = '已在当前时间点插入原生 HTML 步骤角标动效，你可以直接在画布上点击修改文字。';
      summary = '动效 · 已添加原生 HTML 步骤角标';
    } else if (clean.includes('节能') || clean.includes('省电') || clean.includes('低配')) {
      store.selectPerformancePreset('eco');
      reply = '已将全局性能调控切换为「轻载节能」，预览代理降至 720p@30fps 并开启空闲降频。';
      summary = '性能 · 已切换至轻载节能模式';
    } else {
      store.splitAtPlayhead();
      reply = '已在播放头位置完成智能切分，方便你继续波纹删剪或调整局部外观。';
      summary = '剪辑 · 已在播放头切分主轨道';
    }

    setAiMessages((prev) => [
      ...prev,
      userMsg,
      { id: nextUid('a'), role: 'assistant', text: reply, actionSummary: summary },
    ]);
    setAiInput('');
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
            AI
          </button>
        </div>
      </div>

      <div className="sidebar-scroll">
        {store.leftTab === 'assets' && (
          <>
            <div className="section-label">
              <span>原生 HTML 动效库</span>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)', fontWeight: 400 }}>
                点击即加到播放头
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
                  <span className="motion-tile-title">{tpl.title}</span>
                </button>
              ))}
            </div>

            <div className="section-label" style={{ marginTop: 6 }}>
              <span>画面局部遮罩</span>
            </div>
            <div className="chip-row">
              <button className="chip-btn" onClick={() => store.addMask('blur')}>
                + 添加隐私柔化
              </button>
              <button className="chip-btn" onClick={() => store.addMask('spotlight')}>
                + 添加聚光突出
              </button>
            </div>

            <div className="section-label" style={{ marginTop: 6 }}>
              <span>快捷场景预设</span>
            </div>
            <div className="chip-row">
              <button
                className="chip-btn"
                onClick={() =>
                  store.updateAppearance({
                    backgroundKind: 'fluid-ocean',
                    mockup: 'windows11',
                    padding: 64,
                    cornerRadius: 16,
                  })
                }
              >
                深海 Win11
              </button>
              <button
                className="chip-btn"
                onClick={() =>
                  store.updateAppearance({
                    backgroundKind: 'warm-sand',
                    mockup: 'macos',
                    padding: 76,
                    cornerRadius: 18,
                  })
                }
              >
                暖沙极简
              </button>
              <button
                className="chip-btn"
                onClick={() =>
                  store.updateAppearance({
                    backgroundKind: 'graphite-studio',
                    mockup: 'minimal-glass',
                    padding: 52,
                    cornerRadius: 14,
                  })
                }
              >
                石墨工作室
              </button>
            </div>
          </>
        )}

        {store.leftTab === 'subtitles' && (
          <>
            <div className="control-row">
              <button
                className="chip-btn"
                onClick={() => {
                  const id = nextUid('sub');
                  store.replaceSubtitles([
                    ...store.project.subtitles,
                    {
                      id,
                      startTime: Number(store.currentTime.toFixed(2)),
                      endTime: Number((store.currentTime + 2.8).toFixed(2)),
                      primaryText: '新双语字幕',
                      secondaryText: 'New bilingual caption',
                    },
                  ]);
                  store.setSelection({ kind: 'subtitle', id });
                }}
              >
                <IconPlus size={12} /> 新增
              </button>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="chip-btn" onClick={() => srtInputRef.current?.click()}>
                  导入 SRT
                </button>
                <button className="chip-btn" onClick={handleExportSrt}>
                  导出 SRT
                </button>
              </div>
              <input
                ref={srtInputRef}
                type="file"
                accept=".srt,text/plain"
                style={{ display: 'none' }}
                onChange={handleImportSrt}
              />
            </div>

            {store.project.subtitles.map((cue) => {
              const isSelected = store.selection.kind === 'subtitle' && store.selection.id === cue.id;
              return (
                <div
                  key={cue.id}
                  className={`subtitle-item ${isSelected ? 'active' : ''}`}
                  onClick={() => {
                    store.setSelection({ kind: 'subtitle', id: cue.id });
                    store.setCurrentTime(cue.startTime + 0.05);
                  }}
                >
                  <div className="subtitle-time tabular">
                    {cue.startTime.toFixed(2)}s - {cue.endTime.toFixed(2)}s
                  </div>
                  <input
                    className="subtitle-input"
                    value={cue.primaryText}
                    onChange={(e) => {
                      const val = e.target.value;
                      store.replaceSubtitles(
                        store.project.subtitles.map((s) =>
                          s.id === cue.id ? { ...s, primaryText: val } : s
                        )
                      );
                    }}
                  />
                  <input
                    className="subtitle-input secondary"
                    value={cue.secondaryText ?? ''}
                    placeholder="第二语言字幕（可选）"
                    onChange={(e) => {
                      const val = e.target.value;
                      store.replaceSubtitles(
                        store.project.subtitles.map((s) =>
                          s.id === cue.id ? { ...s, secondaryText: val } : s
                        )
                      );
                    }}
                  />
                </div>
              );
            })}
          </>
        )}

        {store.leftTab === 'ai' && (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}>
              {aiMessages.map((m) => (
                <div
                  key={m.id}
                  className="card-box"
                  style={{
                    background:
                      m.role === 'user' ? 'var(--control-well)' : 'var(--panel-raised)',
                    alignSelf: m.role === 'user' ? 'flex-end' : 'stretch',
                  }}
                >
                  <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>{m.text}</div>
                  {m.actionSummary && (
                    <div
                      style={{
                        marginTop: 7,
                        paddingTop: 6,
                        borderTop: '1px solid var(--hairline)',
                        fontSize: 11,
                        color: 'var(--success)',
                        fontWeight: 500,
                      }}
                    >
                      本轮修改已应用 · {m.actionSummary}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="chip-row">
              <button className="chip-btn" onClick={() => runAiCommand('自动规划点击运镜')}>
                自动规划运镜
              </button>
              <button className="chip-btn" onClick={() => runAiCommand('添加 3D 透视运镜')}>
                添加 3D 透视
              </button>
              <button className="chip-btn" onClick={() => runAiCommand('插入 HTML 步骤动效')}>
                插入步骤动效
              </button>
              <button className="chip-btn" onClick={() => runAiCommand('切换节能模式')}>
                切换节能模式
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                runAiCommand(aiInput);
              }}
              style={{ display: 'flex', gap: 6, marginTop: 4 }}
            >
              <input
                className="text-field"
                value={aiInput}
                onChange={(e) => setAiInput(e.target.value)}
                placeholder="输入指令，例如：自动规划运镜..."
              />
              <button
                type="submit"
                className="pill-btn"
                style={{ padding: '0 10px', flexShrink: 0 }}
              >
                <IconSparkles size={13} />
              </button>
            </form>
          </>
        )}
      </div>
    </aside>
  );
};
