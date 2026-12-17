import React, { useState } from 'react';
import { getTotalOutputDuration } from '../core/timelineMap';
import type { ExportRequest } from '../core/types';
import { exportProject } from '../engine/webExporter';
import type { EditorStore } from '../store/editorStore';
import { IconClose, IconExport } from './Icons';

interface ExportModalProps {
  store: EditorStore;
  videoRef: React.RefObject<HTMLVideoElement>;
  cameraVideoRef?: React.RefObject<HTMLVideoElement>;
  wallpaperVideoRef?: React.RefObject<HTMLVideoElement>;
  wallpaperImageRef?: React.RefObject<HTMLImageElement>;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({ store, videoRef, cameraVideoRef, wallpaperVideoRef, wallpaperImageRef, onClose }) => {
  const [req, setReq] = useState<ExportRequest>({
    format: 'mp4',
    codec: 'h264',
    resolution: '1080p',
    fps: store.performanceConfig.captureFps,
    quality: 'balanced',
    encoder: store.performanceConfig.encoder,
  });
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState('');
  const [result, setResult] = useState<{
    filename: string;
    downloadUrl?: string;
    nativePath?: string;
  } | null>(null);

  const totalDur = getTotalOutputDuration(store.project.segments);

  const handleStartExport = async () => {
    setExporting(true);
    setProgress(2);
    setResult(null);
    try {
      const res = await exportProject(
        store.project,
        req,
        store.performanceConfig,
        videoRef.current,
        (pct, msg) => {
          setProgress(pct);
          setStatusText(msg);
        },
        cameraVideoRef?.current ?? null,
        wallpaperVideoRef?.current ?? null,
        wallpaperImageRef?.current ?? null
      );
      setResult(res);
    } catch (err) {
      setStatusText(`导出失败：${err instanceof Error ? err.message : '未知错误'}`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={exporting ? undefined : onClose}>
      <div className="modal-card" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title">导出成片</div>
            <div className="inspector-subtitle tabular">
              {store.project.name} · 时长 {totalDur.toFixed(1)}s · {store.project.appearance.aspectRatio}
            </div>
          </div>
          {!exporting && (
            <button className="icon-btn" onClick={onClose}>
              <IconClose size={15} />
            </button>
          )}
        </div>

        <div className="card-box" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="control-row">
            <span className="control-label">格式</span>
            <div className="chip-row">
              {(['mp4', 'm4a'] as const).map((fmt) => (
                <button
                  key={fmt}
                  className={`chip-btn ${req.format === fmt ? 'active' : ''}`}
                  onClick={() => setReq((r) => ({ ...r, format: fmt }))}
                >
                  {fmt.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          {req.format === 'mp4' && (
            <>
              <div className="control-row">
                <span className="control-label">分辨率</span>
                <div className="chip-row">
                  {(['1080p', '1440p', '4k'] as const).map((res) => (
                    <button
                      key={res}
                      className={`chip-btn tabular ${req.resolution === res ? 'active' : ''}`}
                      onClick={() => setReq((r) => ({ ...r, resolution: res }))}
                    >
                      {res.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>

              <div className="control-row">
                <span className="control-label">帧率</span>
                <div className="chip-row">
                  {([30, 60] as const).map((fps) => (
                    <button
                      key={fps}
                      className={`chip-btn tabular ${req.fps === fps ? 'active' : ''}`}
                      onClick={() => setReq((r) => ({ ...r, fps }))}
                    >
                      {fps} FPS
                    </button>
                  ))}
                </div>
              </div>

              <div className="control-row">
                <span className="control-label">画质档位</span>
                <div className="chip-row">
                  {(
                    [
                      ['compact', '轻量'],
                      ['balanced', '标准'],
                      ['high', '高画质'],
                    ] as const
                  ).map(([q, lbl]) => (
                    <button
                      key={q}
                      className={`chip-btn ${req.quality === q ? 'active' : ''}`}
                      onClick={() => setReq((r) => ({ ...r, quality: q }))}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="control-row">
                <span className="control-label">视频编码</span>
                <div className="chip-row">
                  {(['h264', 'hevc'] as const).map((codec) => (
                    <button
                      key={codec}
                      className={`chip-btn ${req.codec === codec ? 'active' : ''}`}
                      onClick={() => setReq((r) => ({ ...r, codec }))}
                    >
                      {codec.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        {(exporting || statusText) && (
          <div className="card-box">
            <div className="control-row" style={{ marginBottom: 6 }}>
              <span style={{ fontSize: 12 }}>{statusText}</span>
              <span className="tabular" style={{ fontWeight: 600 }}>
                {progress}%
              </span>
            </div>
            <div className="scrub-bar">
              <div className="scrub-fill" style={{ width: `${progress}%` }} />
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          {result?.downloadUrl && (
            <a
              href={result.downloadUrl}
              download={result.filename}
              className="pill-btn"
              style={{ textDecoration: 'none' }}
            >
              保存文件 ({result.filename})
            </a>
          )}
          <button className="export-btn" disabled={exporting} onClick={handleStartExport}>
            <IconExport size={14} />
            <span>{exporting ? '正在导出...' : '开始导出'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
