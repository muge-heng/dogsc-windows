import React, { useEffect, useRef, useState } from 'react';
import {
  hideCurrentWindow,
  setWindowExcludeFromCapture,
  startDraggingCurrentWindow,
} from '../bridge/nativeBridge';
import { IconClose, IconPause, IconPlay } from './Icons';

const MEMO_STORAGE_KEY = 'dogsc_win_memo_text_v1';

const DEFAULT_MEMO =
  '开场：展示 Windows 11 桌面悬浮录制岛与自动运镜。\n\n要点 1：按 Ctrl+Alt+M 在录制中打下剪辑标记点。\n\n要点 2：停止录制后自动进入时间轴，一键生成双语字幕与 3D 运镜。';

export const MemoWindowApp: React.FC = () => {
  const [text, setText] = useState<string>(() => {
    try {
      return localStorage.getItem(MEMO_STORAGE_KEY) || DEFAULT_MEMO;
    } catch {
      return DEFAULT_MEMO;
    }
  });
  const [prompterMode, setPrompterMode] = useState(false);
  const [isScrolling, setIsScrolling] = useState(false);
  const [scrollSpeed, setScrollSpeed] = useState(32); // px/sec
  const [fontSize, setFontSize] = useState(16);
  const scrollBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    document.documentElement.classList.add('transparent-window');
    document.body.classList.add('transparent-window');
    void setWindowExcludeFromCapture(true);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(MEMO_STORAGE_KEY, text);
    } catch {
      // ignore storage errors
    }
  }, [text]);

  useEffect(() => {
    if (!prompterMode || !isScrolling) return;
    let rafId = 0;
    let lastTs = performance.now();
    let carry = 0;

    const step = (now: number) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      const box = scrollBoxRef.current;
      if (box) {
        carry += scrollSpeed * dt;
        if (carry >= 1) {
          const px = Math.floor(carry);
          carry -= px;
          box.scrollTop += px;
          if (box.scrollTop + box.clientHeight >= box.scrollHeight - 2) {
            setIsScrolling(false);
            return;
          }
        }
      }
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [prompterMode, isScrolling, scrollSpeed]);

  return (
    <div className="memo-window-root">
      <div
        className="memo-window-header"
        onMouseDown={(e) => {
          const tag = (e.target as HTMLElement).tagName;
          if (tag !== 'BUTTON' && tag !== 'INPUT') {
            void startDraggingCurrentWindow();
          }
        }}
      >
        <div className="memo-header-left">
          <span className="memo-shield-dot" title="已启用 WDA_EXCLUDEFROMCAPTURE，不会被录进画面" />
          <span className="memo-title">防录屏提词器</span>
        </div>
        <div className="memo-header-actions">
          <button
            className={`chip-btn ${!prompterMode ? 'active' : ''}`}
            onClick={() => {
              setIsScrolling(false);
              setPrompterMode(false);
            }}
          >
            编辑
          </button>
          <button
            className={`chip-btn ${prompterMode ? 'active' : ''}`}
            onClick={() => setPrompterMode(true)}
          >
            提词
          </button>
          <button
            className="icon-btn"
            onClick={() => void hideCurrentWindow()}
            title="隐藏提词器"
          >
            <IconClose size={13} />
          </button>
        </div>
      </div>

      {prompterMode ? (
        <div className="memo-prompter-body">
          <div
            ref={scrollBoxRef}
            className="memo-prompter-scroll"
            style={{ fontSize: `${fontSize}px` }}
          >
            <div style={{ paddingTop: 28, paddingBottom: 96, whiteSpace: 'pre-wrap' }}>
              {text || '暂无提词稿，请切换到「编辑」输入内容。'}
            </div>
          </div>

          <div className="memo-prompter-controls">
            <button
              className="rec-start-btn"
              style={{ height: 26, padding: '0 10px', fontSize: 11.5 }}
              onClick={() => setIsScrolling((s) => !s)}
            >
              {isScrolling ? <IconPause size={12} /> : <IconPlay size={12} />}
              <span>{isScrolling ? '暂停' : '滚动'}</span>
            </button>

            <button
              className="chip-btn"
              onClick={() => {
                setIsScrolling(false);
                if (scrollBoxRef.current) scrollBoxRef.current.scrollTop = 0;
              }}
            >
              回顶
            </button>

            <label className="memo-slider-label tabular" title="滚动速度">
              <span>速 {scrollSpeed}</span>
              <input
                type="range"
                className="range-slider"
                style={{ width: 56 }}
                min={12}
                max={120}
                value={scrollSpeed}
                onChange={(e) => setScrollSpeed(Number(e.target.value))}
              />
            </label>

            <label className="memo-slider-label tabular" title="字号大小">
              <span>字 {fontSize}</span>
              <input
                type="range"
                className="range-slider"
                style={{ width: 46 }}
                min={13}
                max={26}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
              />
            </label>
          </div>
        </div>
      ) : (
        <textarea
          className="memo-editor-textarea"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="在此输入录制提纲或口播稿（此窗口已开启防录屏，不会被录进最终视频）..."
        />
      )}
    </div>
  );
};
