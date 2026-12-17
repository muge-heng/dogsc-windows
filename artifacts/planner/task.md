# DogSC Windows v3.1.0 逐条对标移植清单

## 本轮已完成并验证项
- [x] 1. 工程持久化 (`.dogscproj.json` Rust 侧读写 + 编辑器 1.2s 防抖自动保存 + 打开最近录制自动恢复)
- [x] 2. 全局 Win32 录制标记 (`Ctrl+Alt+M` 在 60Hz 采样器中边沿触发 -> 持久化 `.markers.json` -> 时间轴标尺可点击跳转/双击删除)
- [x] 3. 独立防录屏悬浮提词器与备忘录窗口 (`memo` 独立窗口 + `WDA_EXCLUDEFROMCAPTURE` + 自动滚动提词器速度/字号调控 + 关闭拦截隐藏)
- [x] 4. 真实预览音频播放与导出音量滤镜 (`exporter.rs` 新增 `,volume=` 滤镜，预览 `<video>` 解除静音并与 `audioVolume`/`playbackRate` 实时同步)
- [x] 5. 时间轴直接操控 (主轨道片段入/出点边缘拖拽裁剪，缩放/3D/HTML 动效/字幕片段本体拖拽移动与左右边缘缩放，含磁性吸附)
- [x] 6. 画布舞台直接操控 (HTML 动效卡片直接拖拽定位，柔化/聚光遮罩框画布直接拖拽移动与右下角缩放，`Alt+点击` 画布直设缩放焦点)
- [x] 7. 完整 DogSC 快捷键体系 (`Ctrl+C/V` 复制粘贴片段，`Ctrl+Shift+C/V` 仅复制粘贴外观，`Ctrl+Alt+M` 打标记，`Ctrl+/` 快捷键速查表弹窗，方向键微调)
- [x] 8. 真透视 3D 切片投影与速度驱动动态模糊 (`compositor.ts` 36 切片梯形透视缩窄 + 镜头速度拖影)
- [x] 9. 录制前倒计时 (悬浮录制岛 0s / 3s / 5s 倒计时与取消)
- [x] 10. 真实 FFmpeg 音频波形提取 (`extract_audio_waveform` 2000Hz s16le PCM 峰值提取并渲染到主轨道)
- [x] 11. 真实 FFmpeg 静音气口检测与一键剪除 (`detect_audio_silences` + `removeSilencesFromSegments` 保留 0.08s 呼吸留白)
- [x] 12. 真实视频胶片缩略图条 (`showThumbnails` 采样真实视频帧铺底)
- [x] 13. 片段级画面裁剪与场景样式预设 (`compositor.ts` 应用 `segment.crop` + 右侧检查器裁剪滑块与 4 套内置场景预设)

## 仍待后续继续对标上游 DogSC 补齐的工程项
- [ ] Windows 真实环境 `cargo build` / GitHub Actions 编译产物实机验收（确认 `windows-capture` 2.0.1 与 `wasapi` 在 Windows 11 真机上的运行表现）
- [ ] 摄像头实时美颜滤镜与人像自动居中跟踪（对标上游 `CameraBeautyRenderer.swift` / `CameraBeautyTracking.swift`）
- [ ] 多选片段编组与批量对齐（对标上游 `EditorTimelineMultiSelection.swift` / `EditorGroupInspector.swift`）
- [ ] 自定义动态视频壁纸循环导入导出（对标上游 `ExportLoopingWallpaperVideoReader.swift`）
- [ ] 语音重复句/口误智能识别与字幕词级对齐（对标上游 `SpeechRepeatEvidence.swift` / `SpeechSubtitleAlignment.swift`）
