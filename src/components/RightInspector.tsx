import React, { useRef } from 'react';
import { BUILTIN_SCENE_PRESETS } from '../core/silenceCut';
import type {
  BackgroundStyleKind,
  OpeningTransitionKind,
  WindowMockupKind,
} from '../core/types';
import type { EditorStore } from '../store/editorStore';
import { IconCube3D, IconTrash, IconZoomIn } from './Icons';

interface RightInspectorProps {
  store: EditorStore;
}

export const RightInspector: React.FC<RightInspectorProps> = ({ store }) => {
  const { appearance } = store.project;
  const wallpaperInputRef = useRef<HTMLInputElement | null>(null);

  const handleWallpaperImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const isVideo = file.type.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(file.name);
    store.updateAppearance({
      backgroundKind: isVideo ? 'video-wallpaper' : 'image-wallpaper',
      wallpaperUrl: url,
    });
    store.flashNotice(isVideo ? `已载入循环视频壁纸「${file.name}」` : `已载入图片壁纸「${file.name}」`);
    e.target.value = '';
  };
  const selectedMotion =
    store.selection.kind === 'motion'
      ? store.project.htmlMotions.find((m) => m.id === store.selection.id)
      : undefined;
  const selectedZoom =
    store.selection.kind === 'zoom'
      ? store.project.zoomClips.find((z) => z.id === store.selection.id)
      : undefined;
  const selected3D =
    store.selection.kind === 'screen3d'
      ? store.project.screen3DClips.find((c) => c.id === store.selection.id)
      : undefined;
  const selectedSeg =
    store.selection.kind === 'segment'
      ? store.project.segments.find((s) => s.id === store.selection.id)
      : undefined;

  if (selectedMotion) {
    return (
      <aside className="right-inspector">
        <div className="inspector-header">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div className="inspector-title">动效 · {selectedMotion.name}</div>
              <div className="inspector-subtitle">可直接点击画布文字或在此精细调整</div>
            </div>
            <button className="icon-btn" onClick={store.deleteSelectedItem} title="删除动效">
              <IconTrash size={14} />
            </button>
          </div>
        </div>
        <div className="inspector-scroll">
          <div className="inspector-section">
            <div className="section-label">画面元素</div>
            <div className="control-row">
              <span className="control-label">角标</span>
              <input
                className="text-field"
                style={{ width: 145 }}
                value={selectedMotion.badgeText}
                onChange={(e) => store.updateHtmlMotion(selectedMotion.id, { badgeText: e.target.value })}
              />
            </div>
            <div className="control-row">
              <span className="control-label">主标题</span>
              <input
                className="text-field"
                style={{ width: 145 }}
                value={selectedMotion.titleText}
                onChange={(e) => store.updateHtmlMotion(selectedMotion.id, { titleText: e.target.value })}
              />
            </div>
            <div className="control-row">
              <span className="control-label">副标题</span>
              <input
                className="text-field"
                style={{ width: 145 }}
                value={selectedMotion.subtitleText}
                onChange={(e) => store.updateHtmlMotion(selectedMotion.id, { subtitleText: e.target.value })}
              />
            </div>
          </div>

          <div className="inspector-section">
            <div className="section-label">布局与外观</div>
            <div className="control-row">
              <span className="control-label">水平位置</span>
              <input
                type="range"
                className="range-slider"
                min={10}
                max={90}
                value={selectedMotion.x}
                onChange={(e) => store.updateHtmlMotion(selectedMotion.id, { x: Number(e.target.value) })}
              />
              <span className="control-value tabular">{selectedMotion.x}%</span>
            </div>
            <div className="control-row">
              <span className="control-label">垂直位置</span>
              <input
                type="range"
                className="range-slider"
                min={10}
                max={90}
                value={selectedMotion.y}
                onChange={(e) => store.updateHtmlMotion(selectedMotion.id, { y: Number(e.target.value) })}
              />
              <span className="control-value tabular">{selectedMotion.y}%</span>
            </div>
            <div className="control-row">
              <span className="control-label">大小</span>
              <input
                type="range"
                className="range-slider"
                min={60}
                max={180}
                value={selectedMotion.scale}
                onChange={(e) => store.updateHtmlMotion(selectedMotion.id, { scale: Number(e.target.value) })}
              />
              <span className="control-value tabular">{selectedMotion.scale}%</span>
            </div>
            <div className="control-row">
              <span className="control-label">不透明度</span>
              <input
                type="range"
                className="range-slider"
                min={15}
                max={100}
                value={selectedMotion.opacity}
                onChange={(e) => store.updateHtmlMotion(selectedMotion.id, { opacity: Number(e.target.value) })}
              />
              <span className="control-value tabular">{selectedMotion.opacity}%</span>
            </div>
          </div>

          <button
            className="pill-btn"
            onClick={() => store.setSelection({ kind: 'none', id: null })}
          >
            返回全片设置
          </button>
        </div>
      </aside>
    );
  }

  if (selectedZoom) {
    return (
      <aside className="right-inspector">
        <div className="inspector-header">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div className="inspector-title">运镜缩放</div>
              <div className="inspector-subtitle tabular">
                {selectedZoom.startTime.toFixed(2)}s - {selectedZoom.endTime.toFixed(2)}s
              </div>
            </div>
            <button className="icon-btn" onClick={store.deleteSelectedItem} title="删除缩放段">
              <IconTrash size={14} />
            </button>
          </div>
        </div>
        <div className="inspector-scroll">
          <div className="inspector-section">
            <div className="control-row">
              <span className="control-label">放大倍率</span>
              <input
                type="range"
                className="range-slider"
                min={1.1}
                max={2.8}
                step={0.05}
                value={selectedZoom.scale}
                onChange={(e) =>
                  store.updateZoomClip(selectedZoom.id, { scale: Number(e.target.value) })
                }
              />
              <span className="control-value tabular">{selectedZoom.scale.toFixed(2)}x</span>
            </div>
            <div className="control-row">
              <span className="control-label">推进模式</span>
              <div className="chip-row">
                <button
                  className={`chip-btn ${selectedZoom.paceMode === 'hold' ? 'active' : ''}`}
                  onClick={() => store.updateZoomClip(selectedZoom.id, { paceMode: 'hold' })}
                >
                  定格聚焦
                </button>
                <button
                  className={`chip-btn ${selectedZoom.paceMode === 'slowPush' ? 'active' : ''}`}
                  onClick={() => store.updateZoomClip(selectedZoom.id, { paceMode: 'slowPush' })}
                >
                  缓缓推进
                </button>
              </div>
            </div>
            <div className="control-row">
              <span className="control-label">缓动曲线</span>
              <select
                className="chip-btn"
                value={selectedZoom.easing}
                onChange={(e) =>
                  store.updateZoomClip(selectedZoom.id, {
                    easing: e.target.value as typeof selectedZoom.easing,
                  })
                }
              >
                <option value="spring">弹簧</option>
                <option value="cubic">三次方缓动</option>
                <option value="quintic">五次平滑</option>
                <option value="linear">线性</option>
              </select>
            </div>
          </div>
          <button
            className="pill-btn"
            onClick={() => store.setSelection({ kind: 'none', id: null })}
          >
            返回全片设置
          </button>
        </div>
      </aside>
    );
  }

  if (selected3D) {
    return (
      <aside className="right-inspector">
        <div className="inspector-header">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div className="inspector-title">屏幕 3D 运镜</div>
              <div className="inspector-subtitle tabular">
                {selected3D.startTime.toFixed(2)}s · 时长 {selected3D.duration.toFixed(2)}s
              </div>
            </div>
            <button className="icon-btn" onClick={store.deleteSelectedItem} title="删除 3D 段">
              <IconTrash size={14} />
            </button>
          </div>
        </div>
        <div className="inspector-scroll">
          <div className="inspector-section">
            <div className="control-row">
              <span className="control-label">水平偏航 (Yaw)</span>
              <input
                type="range"
                className="range-slider"
                min={-30}
                max={30}
                value={selected3D.target.rotationY}
                onChange={(e) =>
                  store.updateScreen3DClip(selected3D.id, {
                    target: { ...selected3D.target, rotationY: Number(e.target.value) },
                  })
                }
              />
              <span className="control-value tabular">{selected3D.target.rotationY}°</span>
            </div>
            <div className="control-row">
              <span className="control-label">垂直俯仰 (Pitch)</span>
              <input
                type="range"
                className="range-slider"
                min={-24}
                max={24}
                value={selected3D.target.rotationX}
                onChange={(e) =>
                  store.updateScreen3DClip(selected3D.id, {
                    target: { ...selected3D.target, rotationX: Number(e.target.value) },
                  })
                }
              />
              <span className="control-value tabular">{selected3D.target.rotationX}°</span>
            </div>
            <div className="control-row">
              <span className="control-label">跟随光标动态微倾</span>
              <button
                className={`switch-btn ${selected3D.dynamicTilt ? 'on' : ''}`}
                onClick={() =>
                  store.updateScreen3DClip(selected3D.id, { dynamicTilt: !selected3D.dynamicTilt })
                }
              />
            </div>
          </div>
          <button
            className="pill-btn"
            onClick={() => store.setSelection({ kind: 'none', id: null })}
          >
            返回全片设置
          </button>
        </div>
      </aside>
    );
  }

  const backgrounds: { id: BackgroundStyleKind; label: string }[] = [
    { id: 'fluid-ocean', label: '流体深海' },
    { id: 'warm-sand', label: '暖沙纸感' },
    { id: 'graphite-studio', label: '石墨暗调' },
    { id: 'aurora-mist', label: '极光雾蓝' },
    { id: 'sunset-terracotta', label: '暖橙暮色' },
    { id: 'solid', label: '纯色' },
  ];

  const mockups: { id: WindowMockupKind; label: string }[] = [
    { id: 'windows11', label: 'Win11 窗口' },
    { id: 'macos', label: 'macOS 窗口' },
    { id: 'minimal-glass', label: '极简边框' },
    { id: 'none', label: '无外框' },
  ];

  const openings: { id: OpeningTransitionKind; label: string }[] = [
    { id: 'none', label: '无' },
    { id: 'gather', label: '聚拢' },
    { id: 'slide', label: '侧滑' },
    { id: 'light-3d', label: '轻 3D' },
  ];

  return (
    <aside className="right-inspector">
      <div className="inspector-header">
        <div className="inspector-title">全片设置</div>
        <div className="inspector-subtitle">
          {selectedSeg
            ? `已选中 ${selectedSeg.label} · 变速 ${selectedSeg.playbackRate}x`
            : `共 ${store.project.segments.length} 段主轨道 · 实时联动预览`}
        </div>
      </div>

      <div className="inspector-scroll">
        {store.multiSelection.length >= 2 && (
          <div className="inspector-section">
            <div className="section-label">
              <span>多选编组与对齐 ({store.multiSelection.length} 项)</span>
              <button className="icon-btn" onClick={store.clearMultiSelection}>
                取消
              </button>
            </div>
            <div className="chip-row">
              <button className="chip-btn active" onClick={store.groupSelectedClips}>
                创建编组
              </button>
              <button className="chip-btn" onClick={() => store.alignSelectedClips('earliest')}>
                左边缘对齐
              </button>
              <button className="chip-btn" onClick={() => store.alignSelectedClips('playhead')}>
                对齐播放头
              </button>
              <button
                className="chip-btn"
                onClick={() => store.shiftClipsByDelta(store.multiSelection, -0.5)}
              >
                前移 0.5s
              </button>
              <button
                className="chip-btn"
                onClick={() => store.shiftClipsByDelta(store.multiSelection, 0.5)}
              >
                后移 0.5s
              </button>
            </div>
          </div>
        )}

        {(store.project.clipGroups?.length ?? 0) > 0 && (
          <div className="inspector-section">
            <div className="section-label">已创建编组 ({store.project.clipGroups?.length})</div>
            {(store.project.clipGroups ?? []).map((grp) => (
              <div key={grp.id} className="control-row">
                <span className="control-label">
                  {grp.name} ({grp.members.length} 项)
                </span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    className="icon-btn"
                    onClick={() => store.shiftClipsByDelta(grp.members, -0.5)}
                  >
                    -0.5s
                  </button>
                  <button
                    className="icon-btn"
                    onClick={() => store.shiftClipsByDelta(grp.members, 0.5)}
                  >
                    +0.5s
                  </button>
                  <button className="icon-btn" onClick={() => store.ungroupClipGroup(grp.id)}>
                    解散
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {selectedSeg && !selectedSeg.isFreezeFrame && (
          <div className="inspector-section">
            <div className="section-label">当前片段变速 ({selectedSeg.label})</div>
            <div className="chip-row">
              {[0.5, 1, 1.25, 1.5, 2].map((rate) => (
                <button
                  key={rate}
                  className={`chip-btn tabular ${selectedSeg.playbackRate === rate ? 'active' : ''}`}
                  onClick={() => store.setSegmentSpeed(selectedSeg.id, rate)}
                >
                  {rate}x
                </button>
              ))}
            </div>
            <div className="section-label" style={{ marginTop: 8 }}>
              <span>片段画面裁剪</span>
              {selectedSeg.crop && (
                <button
                  className="icon-btn"
                  onClick={() =>
                    store.commitProject((prev) => ({
                      ...prev,
                      segments: prev.segments.map((s) =>
                        s.id === selectedSeg.id ? { ...s, crop: undefined } : s
                      ),
                    }))
                  }
                >
                  重置
                </button>
              )}
            </div>
            {(['x', 'y', 'width', 'height'] as const).map((field) => {
              const cur = selectedSeg.crop ?? { x: 0, y: 0, width: 1, height: 1 };
              const labels = { x: '左偏移', y: '上偏移', width: '宽度', height: '高度' };
              const minV = field === 'width' || field === 'height' ? 20 : 0;
              const maxV = field === 'width' || field === 'height' ? 100 : 80;
              return (
                <div key={field} className="control-row">
                  <span className="control-label">{labels[field]}</span>
                  <input
                    type="range"
                    className="range-slider"
                    min={minV}
                    max={maxV}
                    value={Math.round(cur[field] * 100)}
                    onChange={(e) => {
                      const val = Number(e.target.value) / 100;
                      const nextCrop = { ...cur, [field]: val };
                      nextCrop.width = Math.min(nextCrop.width, 1 - nextCrop.x);
                      nextCrop.height = Math.min(nextCrop.height, 1 - nextCrop.y);
                      store.commitProject((prev) => ({
                        ...prev,
                        segments: prev.segments.map((s) =>
                          s.id === selectedSeg.id ? { ...s, crop: nextCrop } : s
                        ),
                      }));
                    }}
                  />
                  <span className="control-value tabular">{Math.round(cur[field] * 100)}%</span>
                </div>
              );
            })}
          </div>
        )}

        <div className="inspector-section">
          <div className="section-label">
            <span>场景预设</span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button className="icon-btn" onClick={store.copyAppearance} title="Ctrl+Shift+C">
                复制
              </button>
              <button className="icon-btn" onClick={store.pasteAppearance} title="Ctrl+Shift+V">
                粘贴
              </button>
            </div>
          </div>
          <div className="chip-row">
            {BUILTIN_SCENE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                className="chip-btn"
                onClick={() => {
                  store.updateAppearance(preset.patch);
                  store.flashNotice(`已应用预设「${preset.name}」`);
                }}
              >
                {preset.name}
              </button>
            ))}
          </div>
        </div>

        <div className="inspector-section">
          <div className="section-label">背景</div>
          <div className="chip-row">
            {backgrounds.map((bg) => (
              <button
                key={bg.id}
                className={`chip-btn ${appearance.backgroundKind === bg.id ? 'active' : ''}`}
                onClick={() => store.updateAppearance({ backgroundKind: bg.id })}
              >
                {bg.label}
              </button>
            ))}
          </div>
          <div className="control-row">
            <span className="control-label">背景缓慢流动</span>
            <button
              className={`switch-btn ${appearance.animatedBackground ? 'on' : ''}`}
              onClick={() =>
                store.updateAppearance({ animatedBackground: !appearance.animatedBackground })
              }
            />
          </div>
          <div className="control-row">
            <span className="control-label">自定义动态/图片壁纸</span>
            <button
              className={`chip-btn ${
                appearance.backgroundKind === 'video-wallpaper' ||
                appearance.backgroundKind === 'image-wallpaper'
                  ? 'active'
                  : ''
              }`}
              onClick={() => wallpaperInputRef.current?.click()}
            >
              导入 MP4 / 图片
            </button>
            <input
              ref={wallpaperInputRef}
              type="file"
              accept="video/mp4,video/webm,image/png,image/jpeg,image/webp"
              style={{ display: 'none' }}
              onChange={handleWallpaperImport}
            />
          </div>
          {(appearance.backgroundKind === 'video-wallpaper' ||
            appearance.backgroundKind === 'image-wallpaper') && (
            <>
              <div className="control-row">
                <span className="control-label">壁纸虚化</span>
                <input
                  type="range"
                  className="range-slider"
                  min={0}
                  max={28}
                  value={appearance.wallpaperBlur ?? 0}
                  onChange={(e) =>
                    store.updateAppearance({ wallpaperBlur: Number(e.target.value) })
                  }
                />
                <span className="control-value tabular">{appearance.wallpaperBlur ?? 0}px</span>
              </div>
              <div className="control-row">
                <span className="control-label">壁纸不透明度</span>
                <input
                  type="range"
                  className="range-slider"
                  min={25}
                  max={100}
                  value={appearance.wallpaperOpacity ?? 100}
                  onChange={(e) =>
                    store.updateAppearance({ wallpaperOpacity: Number(e.target.value) })
                  }
                />
                <span className="control-value tabular">{appearance.wallpaperOpacity ?? 100}%</span>
              </div>
            </>
          )}
        </div>

        <div className="inspector-section">
          <div className="section-label">布局与样机</div>
          <div className="control-row">
            <span className="control-label">留白边距</span>
            <input
              type="range"
              className="range-slider"
              min={0}
              max={140}
              value={appearance.padding}
              onChange={(e) => store.updateAppearance({ padding: Number(e.target.value) })}
            />
            <span className="control-value tabular">{appearance.padding}</span>
          </div>
          <div className="control-row">
            <span className="control-label">卡片圆角</span>
            <input
              type="range"
              className="range-slider"
              min={0}
              max={32}
              value={appearance.cornerRadius}
              onChange={(e) => store.updateAppearance({ cornerRadius: Number(e.target.value) })}
            />
            <span className="control-value tabular">{appearance.cornerRadius}</span>
          </div>
          <div className="control-row">
            <span className="control-label">阴影强度</span>
            <input
              type="range"
              className="range-slider"
              min={0}
              max={100}
              value={appearance.shadowStrength}
              onChange={(e) => store.updateAppearance({ shadowStrength: Number(e.target.value) })}
            />
            <span className="control-value tabular">{appearance.shadowStrength}%</span>
          </div>
          <div className="chip-row" style={{ marginTop: 4 }}>
            {mockups.map((m) => (
              <button
                key={m.id}
                className={`chip-btn ${appearance.mockup === m.id ? 'active' : ''}`}
                onClick={() => store.updateAppearance({ mockup: m.id })}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="inspector-section">
          <div className="section-label">光标与点击反馈</div>
          <div className="control-row">
            <span className="control-label">光标倍率</span>
            <input
              type="range"
              className="range-slider"
              min={0.7}
              max={2.4}
              step={0.1}
              value={appearance.cursorScale}
              onChange={(e) => store.updateAppearance({ cursorScale: Number(e.target.value) })}
            />
            <span className="control-value tabular">{appearance.cursorScale.toFixed(1)}x</span>
          </div>
          <div className="control-row">
            <span className="control-label">点击波纹反馈</span>
            <button
              className={`switch-btn ${appearance.clickFeedback ? 'on' : ''}`}
              onClick={() => store.updateAppearance({ clickFeedback: !appearance.clickFeedback })}
            />
          </div>
          <div className="control-row">
            <span className="control-label">静止自动隐藏</span>
            <button
              className={`switch-btn ${appearance.hideIdleCursor ? 'on' : ''}`}
              onClick={() => store.updateAppearance({ hideIdleCursor: !appearance.hideIdleCursor })}
            />
          </div>
        </div>

        <div className="inspector-section">
          <div className="section-label">摄像头画中画与声音</div>
          <div className="control-row">
            <span className="control-label">启用摄像头画中画</span>
            <button
              className={`switch-btn ${appearance.cameraEnabled ? 'on' : ''}`}
              onClick={() => store.updateAppearance({ cameraEnabled: !appearance.cameraEnabled })}
            />
          </div>
          {appearance.cameraEnabled && (
            <>
              <div className="control-row">
                <span className="control-label">人像自然美颜</span>
                <button
                  className={`switch-btn ${appearance.cameraBeautyEnabled ? 'on' : ''}`}
                  onClick={() =>
                    store.updateAppearance({
                      cameraBeautyEnabled: !appearance.cameraBeautyEnabled,
                    })
                  }
                />
              </div>
              {appearance.cameraBeautyEnabled && (
                <>
                  <div className="control-row">
                    <span className="control-label">柔肤强度</span>
                    <input
                      type="range"
                      className="range-slider"
                      min={0}
                      max={100}
                      value={appearance.cameraSkinSmooth ?? 45}
                      onChange={(e) =>
                        store.updateAppearance({ cameraSkinSmooth: Number(e.target.value) })
                      }
                    />
                    <span className="control-value tabular">{appearance.cameraSkinSmooth ?? 45}%</span>
                  </div>
                  <div className="control-row">
                    <span className="control-label">人像提亮</span>
                    <input
                      type="range"
                      className="range-slider"
                      min={-20}
                      max={25}
                      value={appearance.cameraBrightness ?? 6}
                      onChange={(e) =>
                        store.updateAppearance({ cameraBrightness: Number(e.target.value) })
                      }
                    />
                    <span className="control-value tabular">{appearance.cameraBrightness ?? 6}</span>
                  </div>
                  <div className="control-row">
                    <span className="control-label">肤色暖调</span>
                    <input
                      type="range"
                      className="range-slider"
                      min={-20}
                      max={25}
                      value={appearance.cameraWarmth ?? 8}
                      onChange={(e) =>
                        store.updateAppearance({ cameraWarmth: Number(e.target.value) })
                      }
                    />
                    <span className="control-value tabular">{appearance.cameraWarmth ?? 8}</span>
                  </div>
                </>
              )}
              <div className="control-row">
                <span className="control-label">人像居中放大</span>
                <input
                  type="range"
                  className="range-slider"
                  min={1.0}
                  max={1.8}
                  step={0.05}
                  value={appearance.cameraPortraitZoom ?? 1.0}
                  onChange={(e) =>
                    store.updateAppearance({ cameraPortraitZoom: Number(e.target.value) })
                  }
                />
                <span className="control-value tabular">
                  {(appearance.cameraPortraitZoom ?? 1.0).toFixed(2)}x
                </span>
              </div>
              <div className="control-row">
                <span className="control-label">人像构图上下偏移</span>
                <input
                  type="range"
                  className="range-slider"
                  min={-25}
                  max={25}
                  value={appearance.cameraPortraitOffsetY ?? 0}
                  onChange={(e) =>
                    store.updateAppearance({ cameraPortraitOffsetY: Number(e.target.value) })
                  }
                />
                <span className="control-value tabular">{appearance.cameraPortraitOffsetY ?? 0}%</span>
              </div>
            </>
          )}
          <div className="control-row">
            <span className="control-label">主音轨音量</span>
            <input
              type="range"
              className="range-slider"
              min={0}
              max={150}
              value={appearance.audioVolume}
              onChange={(e) => store.updateAppearance({ audioVolume: Number(e.target.value) })}
            />
            <span className="control-value tabular">{appearance.audioVolume}%</span>
          </div>
        </div>

        <div className="inspector-section">
          <div className="section-label">开场与运镜</div>
          <div className="chip-row">
            {openings.map((op) => (
              <button
                key={op.id}
                className={`chip-btn ${appearance.openingTransition === op.id ? 'active' : ''}`}
                onClick={() => store.updateAppearance({ openingTransition: op.id })}
              >
                {op.label}
              </button>
            ))}
          </div>
          <div className="chip-row" style={{ marginTop: 4 }}>
            <button className="pill-btn" onClick={() => store.regenerateAutoZoom(1.55)}>
              <IconZoomIn size={13} /> 一键自动运镜
            </button>
            <button className="pill-btn" onClick={store.addManualZoomAtPlayhead}>
              + 手动缩放
            </button>
            <button className="pill-btn" onClick={store.addScreen3DAtPlayhead}>
              <IconCube3D size={13} /> + 3D 运镜
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
};
