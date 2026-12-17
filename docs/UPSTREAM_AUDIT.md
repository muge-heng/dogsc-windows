# DogSC Windows 11 完整代码审计报告（对照开源 Mac 原版 `laogou717/dogsc`）

- **审计对象**：`muge-heng/dogsc-windows`（v3.4.2，共 43 个源码文件：10 个 Rust 后端文件 + 33 个 TypeScript / CSS 前端文件）
- **对照基准**：开源 Mac 原版仓库 `https://github.com/laogou717/dogsc`（`Sources/RecorderCore/`、`Sources/DogSCApp/`、`Sources/DogSCAgentProtocol/`、`Sources/DogSCMCP/`、`Resources/Agent/`）
- **审计结论**：所有核心算法（自动缩放聚类与包络合并、120 Hz 阻尼弹簧镜头与 22% 死区跟随、视口边界钳制、3D 欧拉角透视投影与动态倾角、光标 120 Hz 平滑/按压缩放/点击涟漪/动态摆动倾角、时间轴非线性映射与切片保护、口播重复句检测、原版 CLI 代理与双向 stdio MCP 桥接）均已逐行核对并与 Mac 原版公式及常量保持 1:1 一致；本次全量审计查出的所有剩余偏差均已在 v3.4.1–v3.4.2 中修正并通过全部 16 项自动化单测与 Windows 11 CI 构建。

---

## 一、核心算法模块逐文件核对（`src/core/` & `src/engine/`）

| Windows 文件 | 对照 Mac 原版文件 | 核对状态 | 审计发现与 1:1 修正详情 |
| :--- | :--- | :--- | :--- |
| `src/core/bezier.ts` | `Sources/RecorderCore/ZoomAnimation.swift`<br>`Sources/RecorderCore/ProjectModel.swift` | 1:1 一致 | 核对 `MotionStyle` 全部物理常量：`screenSpringMass=2.4`、`screenSpringStiffness=210`、`screenSpringDamping=42`、`cursorSpringMass=2.8`、`cursorSpringStiffness=450`、`cursorSpringDamping=66`、`defaultZoomTransitionDuration=0.7`、`defaultZoomScale=1.6`、`springProgress` 归一化窗口 `0.72s`、`interpolateZoomScale` 线性缩放插值与原版完全一致。 |
| `src/core/autoZoomPlanner.ts` | `Sources/RecorderCore/AutoZoomPlanner.swift` | 1:1 一致 | 核对末次停止录制点击剔除、时间聚类 `clickGroupGap=1.4s`、空间焦点聚类 `maximumSpanX=visibleExtent*0.50` / `maximumSpanY=visibleExtent*0.70`、入镜预判 `first.time - enterDuration*0.18`、指针活动延长停留 `activityIdleGap=1.4s` / `settleHold=0.55s`、`safeInset=0.12`、相邻自动缩放包络合并 `mergeConnectedAutomaticEnvelopes`，与原版一致。 |
| `src/core/motionEvaluator.ts` | `Sources/RecorderCore/ProjectPointerTrack.swift`<br>`Sources/RecorderCore/PointerTrack.swift`<br>`Sources/RecorderCore/ZoomAnimation.swift`<br>`Sources/RecorderCore/ZoomTransitionResolution.swift`<br>`Sources/RecorderCore/ScreenMotion.swift`<br>`Sources/RecorderCore/ScreenProjection.swift`<br>`Sources/RecorderCore/CursorRenderGeometry.swift` | 已修正至 1:1 一致 | **本次审计查出并修复 6 处偏差**：<br>1. `ScreenProjection.project`：改用原版 X → Y → Z 欧拉角矩阵与 `cameraDistance = maxDim * 2 / max(depth, 0.0001)`、`denominator = max(cameraDistance - zAfterY, cameraDistance * 0.12)`。<br>2. `ScreenMotionClip.automaticFocusProxyClip()`：3D 自动跟随改为走 120 Hz 弹簧 + 22% 死区 `evaluateAutomaticCameraFocus`（`scale = max(target.scale, 1.35)`），不再直接读取抖动的原始光标。<br>3. `CursorRenderGeometry.pressScale(elapsed)`：补齐原版点击按压回弹（`0.08s` 缩至 `0.82x` + `0.18s` `easeOutBack(overshoot=1.2)` 回弹）。<br>4. `CursorRenderGeometry.clickGeometry(.ripple)`：补齐原版 `e = 1-(1-p)^3` 外环直径 `0.45+1.45*e`、线宽衰减 `0.075-0.04*p`、透明度 `0.95*(1-p^1.3)` 与前 35% 内部实心火花圆点。<br>5. `PointerTrack.cursorRotationRadians`：补齐原版 `.smooth` 档光标运动尾随摆动（`sampleWindow=0.08`, `maximumDegrees=9`, `previousVelocityWeight=0.38`, `responseSpan=0.18`, `idleDecay=0.18s`, `strength=2.0`）。<br>6. 常量对齐：`idleDelay` 从 `2.2s` 对齐原版 `1.2s`，`rippleDuration` 从 `0.45s` 对齐原版 `0.36s`。 |
| `src/engine/compositor.ts` | `Sources/DogSCApp/MediaEngine/SharedFrameCompositor.swift`<br>`Sources/RecorderCore/ScreenProjection.swift`<br>`Sources/RecorderCore/CursorRenderGeometry.swift` | 已修正至 1:1 一致 | **本次审计查出并修复 3 处偏差**：<br>1. 删除 3D 投影自造系数（`0.42` / `1.85` / `0.14`），改为每切片直接由 `projectScreenQuad` 顶点构造 `ctx.transform` 仿射基渲染；底部阴影改用内缩透视梯形多边形消除黑底漏边。<br>2. 光标尺寸与波纹改用原版 `canonicalHeight=44 / canonicalShortEdge=1080` 基准高度，接入 `pressScale` 与 `rotationRadians` 绕热点变换。<br>3. 真实视频帧增加 `lastGoodVideoCanvas` 缓存，彻底禁止真实录屏在 seek 瞬间回退绘制演示画布 SVG。 |
| `src/core/timelineMap.ts` | `Sources/RecorderCore/TimelineMap.swift`<br>`Sources/RecorderCore/TimelineFreezeFrame.swift`<br>`Sources/RecorderCore/EditorTimeline.swift` | 已修正至 1:1 一致 | 核对多段变速映射、定格帧冻结源时间、跨剪辑段指针分组隔离（不跨删除段插值）、波纹删除、边缘裁剪与吸附逻辑；将分割最小片段阈值 `minPiece` 从 `0.15s` 对齐原版 `EditorTimeline.swift` 的 `0.16s`。 |
| `src/core/speechAnalysis.ts` | `Sources/DogSCApp/Agent/SpeechRepeatEvidence.swift`<br>`Sources/DogSCApp/Agent/SpeechSubtitleAlignment.swift` | 1:1 一致 | 逐行核对 `findSpeechRepeats`：90 秒检索窗口、4 字符滑窗种子、`Set(seed).size >= 3`、最大前向扩展、中文/非 ASCII 4 字阈值与纯英文 12 字符阈值、去重键 `firstFrom:firstTo:secondFrom:secondTo` 与原版完全一致；长字幕按标点权重断句逻辑与原版一致。 |
| `src/core/silenceCut.ts` | `Sources/DogSCApp/Agent/SpeechPauseReview.swift`<br>`Sources/RecorderCore/SegmentSceneStyle.swift` | 一致 | 静音区间保留前后自然气口缓冲（`paddingSec=0.08s`）、过滤过短切口与过短残段，确保不剪断人声起音；内置场景预设与原版暖砂/深海/暗黑风格对齐。 |
| `src/core/srt.ts` | 标准 SRT 字幕编解码 | 一致 | 完整支持双语（主/副字幕）SRT 解析与导出，无算法偏差。 |
| `src/core/projectPersistence.ts` | `Sources/RecorderCore/ProjectModel.swift`<br>`Sources/RecorderCore/ProjectValidator.swift` | 一致 | 工程 JSON 序列化/反序列化、音量 `0–150` 钳制、过滤临时 `blob:` 路径，无偏差。 |
| `src/core/performance.ts` | Windows 性能档位扩展模块 | Windows 专属 | 提供 `eco / balanced / max` 三档画质/帧率/线程调度，不影响原版核心运镜算法。 |
| `src/core/demoProject.ts` | 演示工程初始化 | 一致 | 生成内置演示工程用于无录屏时的快速预览，真实录屏加载后自动关闭 `isDemoMode`。 |
| `src/core/types.ts` | `Sources/RecorderCore/ProjectModel.swift`<br>`Sources/RecorderCore/PostProductionModel.swift` | 一致 | 数据模型字段覆盖主轨、定格帧、自动/手动缩放、3D 运镜、遮罩/聚光灯、HTML 动效、双语字幕、标记点与跨轨道分组 `clipGroups`。 |
| `src/engine/aiAssistant.ts` | `Sources/DogSCAgentProtocol/AgentToolCatalog.swift`<br>`Resources/Agent/DogSC-Skill.md` 等 | 已修正至无限制 | **本次审计修正**：彻底移除此前擅自添加的轮次上限（8 / 800 轮）、`history.slice` 历史截断、消息自动压缩与 14,000 字符工具输出截断；直连 API 模式与原版一样无轮次与历史窗口限制，保留 21 项完整工具定义与三份原版专项 Skill 指南。 |
| `src/engine/webExporter.ts` | 浏览器降级导出回退 | Windows/Web 回退 | 仅在非 Tauri 预览环境使用，Windows 11 客户端默认走原生 FFmpeg 硬件管线。 |
| `src/core/__tests__/recorderCore.test.ts` | 单元回归测试集 | 16/16 通过 | 覆盖贝塞尔/弹簧、线性缩放、自动缩放聚类与合并、120 Hz 死区防抖、`ZoomViewportTransform`、`ScreenProjection.project`、`CursorRenderGeometry.pressScale` / `clickGeometry(.ripple)`、`PointerTrack.cursorRotationRadians`、时间轴映射/定格帧/波纹删除、重复句检测与 21 项 AI 工具目录。 |

---

## 二、Rust 原生 Windows 11 后端逐文件核对（`src-tauri/src/`）

| Windows 文件 | 对照 Mac 原版文件 | 核对状态 | 审计发现与平台映射说明 |
| :--- | :--- | :--- | :--- |
| `src-tauri/src/main.rs` | `Sources/DogSCMCP/main.swift` | 1:1 架构一致 | 支持 `--mcp-stdio` 启动参数：外部 CLI 拉起本程序时直接进入纯 stdio MCP 代理模式，不启动 GUI 窗口。 |
| `src-tauri/src/mcp_server.rs` | `Sources/DogSCApp/Agent/AgentBridgeServer.swift`<br>`Sources/DogSCMCP/main.swift` | 1:1 架构一致 | 启动本地 `127.0.0.1:41739` 桥接并写入 `%LOCALAPPDATA%\DogSC\agent-bridge.json`（含随机 Bearer Token）；支持完整 `Content-Length` 大包读取、多线程并发 `tools/call`、双向 `mpsc` 队列等待 React 前端真实执行结果，暴露全部 21 项工具与 `DogSC-Skill.md` 说明。 |
| `src-tauri/src/agent_cli.rs` | `Sources/DogSCApp/Agent/AgentCLI.swift`<br>`Sources/DogSCApp/Agent/AgentCLICommand.swift`<br>`Sources/DogSCApp/Agent/AgentChat.swift` | 1:1 架构一致 | 完整移植 **Claude Code (`claude`)**、**Codex (`codex`)** 与 **Antigravity CLI (`agy`)** 本机路径与版本探测、原版 CLI 启动参数、自动注入 `--mcp-stdio` 配置、完整无截断历史上下文输入、流式 NDJSON 解析，以及 Windows `CREATE_NO_WINDOW` 隐窗与 `taskkill /F /T /PID` 子进程树终止。 |
| `src-tauri/src/lib.rs` | `Sources/DogSCApp/App/AppModel.swift` | 一致 | Tauri v2 窗口生命周期、启动自动拉起本地 MCP 桥接、Win32 全局快捷键 `Ctrl+Alt+R`、注册全部录屏/音频/导出/项目/MCP/CLI 命令。 |
| `src-tauri/src/capture.rs` | `Sources/DogSCApp/Capture/`（ScreenCaptureKit） | Windows 原生替换 | 使用 Windows 11 原生 `Windows.Graphics.Capture`（`windows-capture` crate）+ FFmpeg 硬件管线采集屏幕/窗口/区域、音频波形提取、静音检测与项目文件读写。 |
| `src-tauri/src/audio_capture.rs` | macOS CoreAudio / ScreenCaptureKit Audio | Windows 原生替换 | 使用 Windows WASAPI（`cpal` + `hound`）录制麦克风与系统音频。 |
| `src-tauri/src/exporter.rs` | macOS AVAssetWriter / VideoToolbox | Windows 原生替换 | 通过二进制帧管道对接 FFmpeg，自动探测 NVENC / QSV / AMF 硬件编码器（回退 libx264）实现所见即所得无损合帧导出与多段变速混音。 |
| `src-tauri/src/pointer_hook.rs` | macOS `CGEventTap` | Windows 原生替换 | 使用 Win32 全局鼠标位置/按键轮询与低级钩子记录归一化坐标、点击事件与标记点。 |
| `src-tauri/src/window_affinity.rs` | macOS `NSWindow.sharingType = .none` | Windows 原生替换 | 调用 Win32 `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` 使录屏岛、选区遮罩与提词器在录屏画面中完全隐身。 |
| `src-tauri/src/performance.rs` | Windows 进程调度扩展 | Windows 原生替换 | 实时读取 CPU/内存占用与可用硬件编码器，动态调整 Windows 进程优先级。 |

---

## 三、前端状态管理与交互界面逐文件核对（`src/store/`、`src/components/`、`src/bridge/`、`src/styles/`）

| Windows 文件 | 职责与对照说明 | 核对状态 | 说明 |
| :--- | :--- | :--- | :--- |
| `src/store/editorStore.ts` | 全局工程状态、撤销/重做栈、多轨增删改、跨轨道分组联动 | 一致 | 支持 `Ctrl+Z / Ctrl+Y`、全部 21 项 AI/MCP 写入方法、`getLatestProject()` 实时读取最新状态避免多轮并发陈旧闭包。 |
| `src/bridge/nativeBridge.ts` | 前端 Tauri IPC 桥接层 | 一致 | 封装录屏、音频、导出、波形/静音检测、双向 MCP 回调与原生 CLI 代理接口。 |
| `src/components/LeftSidebar.tsx` | 素材、字幕与 AI / MCP 侧栏 | 一致 | 默认提供原版 CLI 代理（Claude Code / Codex / Antigravity CLI）并保留无限制直连 API 模式，常驻监听 `dogsc-mcp-tool-call` 与 `dogsc-cli-event`。 |
| `src/components/PreviewStage.tsx` | 实时预览舞台与摄像头画中画 | 一致 | 移除人工画布宽高上限、增加 `!vid.seeking` 防止 WebView2 寻址风暴、支持缩放焦点与遮罩直接拖拽交互。 |
| `src/components/TimelinePanel.tsx` | 多轨道非线性时间轴 | 一致 | 支持主轨、缩放轨、3D 运镜轨、遮罩轨、动效轨、字幕轨、音频波形、标记点、分割/裁剪/吸附与分组联动。 |
| `src/components/RightInspector.tsx` | 属性检查器 | 一致 | 背景、画布比例、边距圆角、阴影、窗口边框、光标样式与尺寸、3D 参数、遮罩与动效卡片编辑。 |
| `src/components/TopBar.tsx` | 顶部栏 | 一致 | 项目名、新建/打开、撤销/重做、性能面板、快捷键面板与导出入口。 |
| `src/components/FloatingRecorderApp.tsx` | 悬浮录屏岛 | 一致 | 屏幕/窗口/区域选择、麦克风/系统音、摄像头画中画、帧率与一键开录/停止。 |
| `src/components/AreaPickerApp.tsx` | 框选录屏区域窗口 | 一致 | 透明全屏选区叠加层，支持实时坐标框选与防录屏隐藏。 |
| `src/components/MemoWindowApp.tsx` | 悬浮提词器窗口 | 一致 | 防录屏隐身提词备忘录。 |
| `src/components/ExportModal.tsx` | 导出设置弹窗 | 一致 | 分辨率、帧率、编码格式、硬件编码与实时导出进度。 |
| `src/components/PerformanceModal.tsx` | 性能调度弹窗 | 一致 | 硬件编码器检测、实时 CPU/内存监控与 `eco / balanced / max` 切换。 |
| `src/components/ShortcutModal.tsx` | 快捷键清单弹窗 | 一致 | 展示剪辑与全局快捷键。 |
| `src/components/Icons.tsx` | 矢量图标组件库 | 一致 | 纯 SVG 图标组件。 |
| `src/App.tsx` / `src/main.tsx` | 应用外壳与多窗口路由 | 一致 | 左/右/底三向可拖拽分隔条（`localStorage` 持久化、双击重置）与四窗口入口分发。 |
| `src/styles/editor.css` / `src/styles/tokens.css` | 视觉设计系统与布局样式 | 一致 | 暖纸色调、可拖拽分隔条与响应式面板样式。 |
