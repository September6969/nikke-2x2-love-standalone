## Web 加载优化版

`87dec01` 对应已核对的 WebP、WOFF2 与分包版本。构建当前 main 前先运行 `python -m pip install -r tools/requirements-web.txt`，再执行下方构建命令。使用本机配置时不必重复 configure。请在构建后从 dist-web 提供服务，避免混用旧媒体索引与新纹理。原始 V2 逐文件验收命令只适用于下方基线标签。

## Web V2 构建

生产基线为标签 `web-v2-d5dd5501`，对应 Pages 部署 `d5dd5501`。需要 Python 3.11+、Node.js 22+ 和本地资源。Git 不含原始音画、私有 UI 绑定、玩家存档或发行包。

在已有 V2 资源的机器上运行以下命令。配置仅需执行一次，写入用户目录 `.config/nikke-2x2-love/v2-root.txt`。也可设置环境变量 `NIKKE_V2_ROOT` 临时指定目录。

```powershell
python tools/web_v2.py configure 'E:\Nikke Archive\workspace\publish-staging\rc-prism-final-v2'
npm.cmd ci --ignore-scripts
npm.cmd run build:browser
npm.cmd run typecheck
npm.cmd run test:v2
npm.cmd run preview:browser
```

输出目录为 `dist-web`。本地输入目录应包含 `assets/arena-ui/`、`src/ui/` 下的 choiceMotion.json、choiceEntryMotion.json、flowLayout.json、uvShaderSource.ts，以及已校验的 `2x2-love-v2-web.zip`。移动到其他机器时保留上述结构并重新配置。准备步骤只填充缺失文件。切换资源版本时使用干净检出，避免沿用旧输入。桌面开发另需完整 assets 和 Electron 安装脚本。

在生产基线标签执行 `npm run verify:v2` 会将源码构建的入口、脚本、样式和全部静态文件逐一对比发布包。打包脚本复用包中已转码媒体、已编译剧情及部署配置，避免重复转码。修改剧情或媒体需同步更新发行输入和校验值。不要把整个工作区上传为站点。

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

## 手机浏览器版（本地 HTTP）

`npm run build:web` 只生成前端代码，不会复制原作媒体、编译数据或存档。用您有权使用的数据和媒体在本地运行时，静态目录结构如下：

```text
out/
├─ index.html
├─ assets/           # Vite 生成的 JS / CSS，保留原样
├─ compiled/         # manifest.json、scenes/ 及其他编译数据
└─ media/            # 仅放有权使用的媒体；相对路径、文件名须和 manifest 一致
```

从 `out/` 启一个本地 HTTP 静态服务器，例如 `python -m http.server --bind 127.0.0.1 8080 --directory out`，用浏览器打开 `http://127.0.0.1:8080/`。可放在子目录，入口用以 `/` 结尾的地址或 `index.html`。直接双击 HTML 不是网页模式。浏览器的进度仍保存在当前浏览器的本地存储，不读写 Electron 的存档，也不与其他浏览器同步。不要把无权公开的剧情数据或媒体部署到公开站点。

手机首页可上下滑；流程图单指平移、双指或 ＋/－ 缩放，轻触节点进入剧情；对话太长和选项太多时可在相应区域竖滑。桌面 Electron 仍使用原离线路径、存档和快捷键。

只用合成数据和生成的测试图做 Chromium 回归（不读真实存档或媒体）：构建后安装 Python Playwright 和 Chromium，再运行 `python tools/verify_mobile_web.py --bundle out`。已经安装独立 Chromium 时，可附 `--chromium /path/to/chromium`。

## 仓库结构

- `electron/`：Electron 主进程与预加载脚本（特权 `asset://` 协议、`.wav` → `.ogg` 智能回退与本地 JSON 存档 IPC）
- `src/`：PixiJS + Spine 4.1 舞台渲染（面部五官居中、对称多人站位、Track 1 语音口型驱动）、WebAudio 低延迟打字机与 UI 音效池、Story Flow 流程图、BlaBla 手机聊天复刻及各弹窗
- `compiled/`：编译后的 `manifest.json`、117 个场景 JSON 及 48 个补充聊天/剧场 JSON
- `tools/`：媒体采集、剧情编译、原版 UI 音效提取、Windows 便携打包与 Playwright/Electron 全流程回归脚本

## 声明

本项目为面向归档与学习目的的非商业粉丝复刻播放器，所有角色立绘、剧情文本、语音及音乐版权均归原权利方 **SHIFT UP / Level Infinite** 所有，请勿用于任何商业用途。
