# DogSC for Windows 11

将开源 macOS 录屏与轻量剪辑工具 [laogou717/dogsc](https://github.com/laogou717/dogsc) 移植至 **Windows 11+** 的跨端桌面工程，采用 **Tauri v2（Rust 原生后端 + Windows 11 内置 WebView2 + React 18 + TypeScript + FFmpeg 硬件编码）**，完整复刻原版温润银灰/石墨双主题界面与核心运镜手感，并新增独立的**性能消耗调控中心**。

## 核心特性

1. **1:1 视觉与动效复刻**
   - 直接沿用上游 `EditorDesignTokens.swift` 色值体系（浅色 `#F2F2F0 / #FAFAF9 / #FFFFFF`、深色 `#1B1B1A / #232322 / #2D2D2B`、暖橙强调色 `#C4633F`）与内置阿里巴巴普惠体 3 字体。
   - 完整三栏工作区 + 底部五轨联动时间线（字幕、画面叠加/HTML 动效、主轨道、缩放、3D 运镜）。
2. **忠实移植 `RecorderCore` 核心算法**
   - 点击自动运镜规划（自动剔除停止录制点击、按点击簇平滑聚焦、跨切点不乱跳）。
   - 精确牛顿-拉夫森 + 二分法贝塞尔求解器、临界阻尼弹簧缓动、对数缩放插值、屏幕 3D 透视与跟随光标动态微倾。
   - 分割、波纹删剪、变速、定格帧、边界磁吸、完整撤销/重做历史栈。
3. **性能消耗调控中心（新增）**
   - 三档一键预设：**轻载节能**（720p@30fps 代理、空闲 1.2s 自动停帧、低于正常进程优先级）、**均衡模式**、**全速原画**。
   - 细粒度调控：预览分辨率代理（50%/75%/100%）、预览帧率上限（24/30/60 FPS）、空闲/后台自动 0 FPS 停帧、动态背景暂停、减少界面微动效、硬件编码器选择（自动探测 NVENC / QSV / AMF / libx264）、导出进程优先级与实时资源监控条。
4. **Windows 11 原生能力替换**
   - `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`：录制岛与提词器/备忘录自动防录进画面。
   - Windows 11 屏幕/窗口采集与系统音录制。
   - 原生 FFmpeg 硬件加速导出（H.264 / HEVC MP4、M4A、最高 4K 60 FPS）。

## 两种使用方式

### 方式一：双击即用（免编译 Rust，立即体验完整功能）

压缩包内已包含预构建好的 `dist/`，在 Windows 11 上只需安装 Python 3（系统自带或 Microsoft Store）并双击 **`start.bat`**，会自动在本地独占高端口 `41729` 启动并在浏览器中打开完整编辑器（支持开箱演示工程、直接录屏、导入本地视频剪辑、自动运镜、双语字幕、HTML 动效与导出）。

### 方式二：编译原生 Windows 11 桌面客户端（Tauri v2 `.exe`）

需要安装 Node.js 18+、Rust 工具链以及可选的 FFmpeg（加入系统 `PATH`）：

1. 双击运行 **`build-windows.bat`**（或在终端执行 `npm install && npx tauri build`）。
2. 编译完成后可在 `src-tauri/target/release/bundle/nsis/` 获取 Windows 11 安装包。
3. 也可直接推送至 GitHub，触发 `.github/workflows/build-windows.yml` 云端自动构建 `.exe`。

## 常用快捷键

- `Space`：播放 / 暂停
- `Ctrl + Z` / `Ctrl + Shift + Z`：撤销 / 重做
- `Ctrl + B`：在播放头分割片段
- `V` / `C`：切换选择工具 / 切割工具
- `Delete`：删除选中片段或波纹删剪
- `Ctrl + K`：唤出左侧 AI 助手
