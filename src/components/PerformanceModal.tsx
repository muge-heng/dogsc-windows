import React from 'react';
import { estimatePerformanceScore } from '../core/performance';
import type {
  EncoderPreference,
  ProcessPriorityLevel,
  SystemResourceStats,
} from '../core/types';
import type { EditorStore } from '../store/editorStore';
import { IconClose } from './Icons';

interface PerformanceModalProps {
  store: EditorStore;
  stats: SystemResourceStats;
  onClose: () => void;
}

export const PerformanceModal: React.FC<PerformanceModalProps> = ({
  store,
  stats,
  onClose,
}) => {
  const cfg = store.performanceConfig;
  const score = estimatePerformanceScore(cfg);

  const presets: {
    id: 'eco' | 'balanced' | 'max';
    title: string;
    desc: string;
  }[] = [
    {
      id: 'eco',
      title: '轻载节能',
      desc: '适合笔记本离电或轻薄本：720p@30fps 预览、空闲 1.2s 自动停帧、低优先级导出。',
    },
    {
      id: 'balanced',
      title: '均衡模式',
      desc: '默认推荐：60fps 硬件采集、代理预览流畅不掉帧、2s 空闲降频。',
    },
    {
      id: 'max',
      title: '全速原画',
      desc: '适合插电独显：原生 60fps 全精度预览、1GB 缓存、高优先级满速导出。',
    },
  ];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title">性能消耗调控中心</div>
            <div className="inspector-subtitle">
              实时控制采集、预览与导出的 CPU / 显卡 / 内存占用（不影响最终成片画质）
            </div>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <IconClose size={15} />
          </button>
        </div>

        {/* Live Telemetry Summary */}
        <div
          className="card-box tabular"
          style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}
        >
          <div>
            <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>当前负荷</div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>{score.label}</div>
          </div>
          <div>
            <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>CPU 占用</div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>{stats.cpuUsagePercent}%</div>
          </div>
          <div>
            <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>内存占用</div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>{stats.memoryUsedMb} MB</div>
          </div>
          <div>
            <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>编码加速</div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>{stats.activeEncoder}</div>
          </div>
        </div>

        {/* 3 Global Presets */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
          {presets.map((p) => (
            <button
              key={p.id}
              className="card-box"
              style={{
                textAlign: 'left',
                cursor: 'pointer',
                borderColor: cfg.preset === p.id ? 'var(--accent)' : 'var(--hairline)',
              }}
              onClick={() => store.selectPerformancePreset(p.id)}
            >
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>{p.title}</div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                {p.desc}
              </div>
            </button>
          ))}
        </div>

        {/* Granular Controls */}
        <div className="card-box" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="section-label">预览与渲染节流</div>
          <div className="control-row">
            <span className="control-label">预览分辨率代理</span>
            <div className="chip-row">
              {([0.5, 0.75, 1.0] as const).map((sc) => (
                <button
                  key={sc}
                  className={`chip-btn tabular ${cfg.previewScale === sc ? 'active' : ''}`}
                  onClick={() =>
                    store.updatePerformance({
                      previewScale: sc,
                      previewQuality: sc === 1 ? 'native' : 'smooth',
                    })
                  }
                >
                  {sc === 0.5 ? '50% 省电' : sc === 0.75 ? '75% 均衡' : '100% 原画'}
                </button>
              ))}
            </div>
          </div>

          <div className="control-row">
            <span className="control-label">预览帧率上限</span>
            <div className="chip-row">
              {([24, 30, 60] as const).map((fps) => (
                <button
                  key={fps}
                  className={`chip-btn tabular ${cfg.previewMaxFps === fps ? 'active' : ''}`}
                  onClick={() => store.updatePerformance({ previewMaxFps: fps })}
                >
                  {fps} FPS
                </button>
              ))}
            </div>
          </div>

          <div className="control-row">
            <span className="control-label">空闲/后台自动暂停渲染 (0 FPS)</span>
            <button
              className={`switch-btn ${cfg.idleThrottleEnabled ? 'on' : ''}`}
              onClick={() =>
                store.updatePerformance({ idleThrottleEnabled: !cfg.idleThrottleEnabled })
              }
            />
          </div>

          <div className="control-row">
            <span className="control-label">预览时暂停动态流动背景</span>
            <button
              className={`switch-btn ${cfg.pauseAnimatedBgInPreview ? 'on' : ''}`}
              onClick={() =>
                store.updatePerformance({
                  pauseAnimatedBgInPreview: !cfg.pauseAnimatedBgInPreview,
                })
              }
            />
          </div>

          <div className="control-row">
            <span className="control-label">减少界面微动效</span>
            <button
              className={`switch-btn ${cfg.reduceUiMotion ? 'on' : ''}`}
              onClick={() => store.updatePerformance({ reduceUiMotion: !cfg.reduceUiMotion })}
            />
          </div>
        </div>

        <div className="card-box" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="section-label">采集、硬件编码与系统优先级</div>
          <div className="control-row">
            <span className="control-label">默认采集帧率</span>
            <div className="chip-row">
              {([30, 60] as const).map((fps) => (
                <button
                  key={fps}
                  className={`chip-btn tabular ${cfg.captureFps === fps ? 'active' : ''}`}
                  onClick={() => store.updatePerformance({ captureFps: fps })}
                >
                  {fps} FPS
                </button>
              ))}
            </div>
          </div>

          <div className="control-row">
            <span className="control-label">视频硬件编码器</span>
            <select
              className="chip-btn"
              value={cfg.encoder}
              onChange={(e) =>
                store.updatePerformance({ encoder: e.target.value as EncoderPreference })
              }
            >
              <option value="auto">自动探测 (NVENC / QSV / AMF)</option>
              <option value="nvenc">NVIDIA NVENC</option>
              <option value="qsv">Intel QuickSync (QSV)</option>
              <option value="amf">AMD AMF</option>
              <option value="x264">纯 CPU (libx264)</option>
            </select>
          </div>

          <div className="control-row">
            <span className="control-label">Windows 导出进程优先级</span>
            <select
              className="chip-btn"
              value={cfg.exportPriority}
              onChange={(e) =>
                store.updatePerformance({
                  exportPriority: e.target.value as ProcessPriorityLevel,
                })
              }
            >
              <option value="below-normal">低于正常（不卡顿其他软件）</option>
              <option value="normal">正常</option>
              <option value="high">高优先级（最快导出）</option>
            </select>
          </div>

          <div className="control-row">
            <span className="control-label">画布右上角显示实时资源监控条</span>
            <button
              className={`switch-btn ${cfg.showResourceOverlay ? 'on' : ''}`}
              onClick={() =>
                store.updatePerformance({ showResourceOverlay: !cfg.showResourceOverlay })
              }
            />
          </div>
        </div>
      </div>
    </div>
  );
};
