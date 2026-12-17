import React, { useEffect, useState } from 'react';
import {
  cancelAreaSelection,
  confirmAreaSelection,
  setWindowExcludeFromCapture,
} from '../bridge/nativeBridge';

interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const AreaPickerApp: React.FC = () => {
  const [dragging, setDragging] = useState(false);
  const [startPt, setStartPt] = useState<{ x: number; y: number } | null>(null);
  const [rect, setRect] = useState<RectBox | null>(null);

  useEffect(() => {
    document.documentElement.classList.add('transparent-window');
    document.body.classList.add('transparent-window');
    void setWindowExcludeFromCapture(true);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        void cancelAreaSelection();
      } else if (e.key === 'Enter' && rect && rect.w >= 40 && rect.h >= 40) {
        void submitRect(rect);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rect]);

  const submitRect = async (box: RectBox) => {
    const dpr = window.devicePixelRatio || 1;
    await confirmAreaSelection({
      x: Math.round(box.x * dpr),
      y: Math.round(box.y * dpr),
      width: Math.round(box.w * dpr),
      height: Math.round(box.h * dpr),
    });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('.area-picker-toolbar')) return;
    setDragging(true);
    setStartPt({ x: e.clientX, y: e.clientY });
    setRect({ x: e.clientX, y: e.clientY, w: 0, h: 0 });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragging || !startPt) return;
    const x = Math.min(startPt.x, e.clientX);
    const y = Math.min(startPt.y, e.clientY);
    const w = Math.abs(e.clientX - startPt.x);
    const h = Math.abs(e.clientY - startPt.y);
    setRect({ x, y, w, h });
  };

  const handleMouseUp = () => {
    if (!dragging) return;
    setDragging(false);
  };

  const dpr = window.devicePixelRatio || 1;
  const physW = rect ? Math.round(rect.w * dpr) : 0;
  const physH = rect ? Math.round(rect.h * dpr) : 0;

  return (
    <div
      className="area-picker-overlay"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {!rect && (
        <div className="area-picker-hint">
          按住鼠标左键拖动框选录制区域 · 按 Esc 取消
        </div>
      )}

      {rect && rect.w > 4 && rect.h > 4 && (
        <>
          <div
            className="area-selection-box"
            style={{
              left: rect.x,
              top: rect.y,
              width: rect.w,
              height: rect.h,
            }}
          >
            <div className="area-size-badge tabular">
              {physW} x {physH}
            </div>
          </div>

          {!dragging && rect.w >= 40 && rect.h >= 40 && (
            <div
              className="area-picker-toolbar"
              style={{
                left: Math.min(window.innerWidth - 240, Math.max(12, rect.x + rect.w - 220)),
                top: Math.min(window.innerHeight - 52, rect.y + rect.h + 10),
              }}
            >
              <button className="rec-start-btn" onClick={() => void submitRect(rect)}>
                确认录制区域
              </button>
              <button className="pill-btn" onClick={() => setRect(null)}>
                重选
              </button>
              <button className="pill-btn" onClick={() => void cancelAreaSelection()}>
                取消
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
