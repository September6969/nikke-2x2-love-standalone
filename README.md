# NIKKE 2×2 LOVE — 本地离线独立复刻版

基于 **Electron + PixiJS v7 + `@pixi-spine/all-4.1` (Spine 4.1.20)** 构建的《胜利女神：妮姬（GODDESS OF VICTORY: NIKKE）》活动剧情 **《2×2 LOVE》** Windows 本地离线独立运行版。

## 直接游玩（推荐）

前往本仓库 **[Releases](https://github.com/September6969/nikke-2x2-love-standalone/releases)** 页面下载最新压缩包 `NIKKE-2x2-LOVE-win64-portable.zip`（约 432 MB，内置全部离线资源与压缩语音），解压后双击 `NIKKE-2x2-LOVE.exe` 即可直接离线运行，无需安装 Node.js 或 Python。

- 存档默认保存在：`%APPDATA%\nikke-2x2-love-standalone\saves\progress.json`
- 若需从零体验或自由浏览全分支：
  - **正常周目**：剧情内选项禁用道具跳过外挂，按路线收集 65 个道具；通关 Part 1/Part 2 Normal 及以上结局后自动解锁「优秀教师资格证」「优秀学生证」「黑暗之匙 A / B」，进而解锁全部 Bad End 与隐藏章。
  - **全览模式**：进入「STORY FLOW 流程图」后，点击右上角 **「全节点自由解锁」** 即可一键开启全部 117 节点、65 个道具与 54 张图鉴。

## 快捷键与操作说明

- **剧情播放**：左键点击 / `Space` / `Enter` / `→` 推进；`Ctrl` / `SKIP` 快进；`A` / `AUTO` 自动播放；滚轮向上 / `L` 查看对话记录与重听语音；`S` 存/读档；鼠标右键 / `H` / `Esc` 隐藏 UI。
- **Story Flow 流程图**：左键拖拽画布，滚轮或右上角按钮缩放；支持 Part 1 / Part 2（含隐藏章） / 117 节点全览。

## 从源码构建与开发

本仓库已包含全部前端源码、Electron 壳工程与 `compiled/` 编译剧情数据（117 场景 + 48 补充档案）。由于 GitHub 单文件体积及仓库体积限制，大型音画媒体资产（`assets/`）随 Releases 分发，未纳入 Git 源码树。

```powershell
# 1. 安装依赖
npm install

# 2. 放入离线 assets/ 目录（可直接从 Release 解压包的 resources/app/assets/ 复制），
#    或运行仓库内的采集脚本（需本地资料源）：
#    python tools/collect_assets.py
#    python tools/compile_data.py

# 3. 本地开发构建并启动
npm run typecheck
npm start

# 4. 打包 Windows 免安装便携版与压缩包（需本机 ffmpeg 将 WAV 语音压缩为 Ogg Opus）
npm run package:win
```

## 仓库结构

- `electron/`：Electron 主进程与预加载脚本（特权 `asset://` 协议、`.wav` → `.ogg` 智能回退与本地 JSON 存档 IPC）
- `src/`：PixiJS + Spine 4.1 舞台渲染（面部五官居中、对称多人站位、Track 1 语音口型驱动）、WebAudio 低延迟打字机与 UI 音效池、Story Flow 流程图、BlaBla 手机聊天复刻及各弹窗
- `compiled/`：编译后的 `manifest.json`、117 个场景 JSON 及 48 个补充聊天/剧场 JSON
- `tools/`：媒体采集、剧情编译、原版 UI 音效提取、Windows 便携打包与 Playwright/Electron 全流程回归脚本

## 声明

本项目为面向归档与学习目的的非商业粉丝复刻播放器，所有角色立绘、剧情文本、语音及音乐版权均归原权利方 **SHIFT UP / Level Infinite** 所有，请勿用于任何商业用途。
