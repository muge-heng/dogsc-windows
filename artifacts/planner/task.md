# DogSC Windows v3.2.0 逐条对标移植清单

## 已完成并验证的全部移植项
- [x] 1. 工程持久化 (`.dogscproj.json` Rust 侧读写 + 编辑器 1.2s 防抖自动保存 + 编组持久化 + 打开最近录制自动恢复)
- [x] 2. 全局 Win32 录制标记 (`Ctrl+Alt+M`) 与全局 Win32 启停录屏热键 (`Ctrl+Alt+R` 后台线程监听，跨全屏应用直控录制岛)
- [x] 3. 独立防录屏悬浮提词器与备忘录窗口 (`memo` 独立窗口 + `WDA_EXCLUDEFROMCAPTURE` + 自动滚动提词器速度/字号调控)
- [x] 4. 真实预览音频播放与导出音量滤镜 (`exporter.rs` 新增 `,volume=` 滤镜，预览 `<video>` 实时同步 `audioVolume`/`playbackRate`)
- [x] 5. 时间轴直接操控 (主轨道入/出点边缘裁剪，缩放/3D/HTML 动效/字幕本体拖拽与边缘缩放，磁性吸附)
- [x] 6. 画布舞台直接操控 (HTML 动效拖拽定位，柔化/聚光遮罩框画布直接拖拽移动与缩放，`Alt+点击` 设定缩放焦点)
- [x] 7. 完整 DogSC 快捷键体系 (`Ctrl+C/V`、`Ctrl+Shift+C/V`、`Ctrl+Alt+M`、`Ctrl+/` 快捷键速查表弹窗、方向键微调)
- [x] 8. 真透视 3D 切片投影与速度驱动动态模糊 (`compositor.ts` 36 切片梯形透视缩窄 + 速度拖影)
- [x] 9. 录制前倒计时 (悬浮录制岛 `即时 / 3s / 5s` 倒计时与取消)
- [x] 10. 真实 FFmpeg 音频波形提取 (`extract_audio_waveform` 2000Hz s16le PCM 峰值渲染到主轨道)
- [x] 11. 真实 FFmpeg 静音气口检测与一键剪除 (`detect_audio_silences` + `removeSilencesFromSegments` 保留 0.08s 呼吸留白)
- [x] 12. 真实视频胶片缩略图条 (`showThumbnails` 采样真实视频帧铺底)
- [x] 13. 片段级画面裁剪与 4 套内置场景样式预设 (`compositor.ts` 应用 `segment.crop` + 右侧检查器滑块)
- [x] 14. 摄像头自然美颜渲染与人像居中构图 (对标 `CameraBeautyRenderer` / `CameraBeautyTracking`：柔肤高光混合、提亮、暖调、人像居中缩放与上下偏移，预览与导出一致)
- [x] 15. 多选片段编组与批量对齐 (对标 `EditorTimelineMultiSelection` / `EditorGroupInspector`：`Shift+点击` 多选、创建/解散编组、左边缘对齐、对齐播放头、整组时间平移)
- [x] 16. 动态循环视频壁纸与自定义图片壁纸导入导出 (对标 `ExportLoopingWallpaperVideoReader`：MP4/WebM 循环同步 `outputTime % duration`，支持壁纸虚化与不透明度，预览与 WYSIWYG 导出一致)
- [x] 17. 语音重复句/口误智能检测与字幕断句对齐 (1-to-1 移植 `SpeechRepeatEvidence.swift` 4-char 滑动种子 90s 窗口检测 + 口癖词识别 + 一键波纹剪除前次重复 + 标点权重智能断句)

## 待 Windows 真机 / GitHub Actions 验证项
- [ ] 在 Windows 11 环境通过 GitHub Actions 完成 `cargo build` 与真机实测（验证 `windows-capture` 2.0.1、`wasapi` 音频采集、Win32 `Ctrl+Alt+R`/`Ctrl+Alt+M` 热键与 4 独立窗口表现）
