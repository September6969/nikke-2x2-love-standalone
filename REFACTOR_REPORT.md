# 2×2 LOVE：Electron 回归工具隔离报告

**P0 完成。** 两个 GUI 测试入口不再去默认配置读、清空、备份和恢复用户存档。本次只改 `tools/` 中 5 个文件：两个测试入口、专用启动文件、共用配置守卫及宿主无关用例。改动没有进入正式游戏入口，界面、规则、媒体、编译剧情和依赖均未修改。

- 代码：`f100fc0514a0fc27faaf7c80c44b4253de360a7d` · `refactor(test-tools): 隔离 Electron 回归测试存档`。父提交为 `734b4c661a81c8aec5b812693afb4db6a3b79c66`。
- 每个运行创建不同的临时目录。专用启动器在载入游戏代码前核对标记、启动路径和空存档目录，绑定并检查 `userData` 和 `sessionData`。Playwright 再确认实际路径后才运行测试场景。
- 正常失败或成功会先关闭进程，再清理本次临时目录；若关闭失败则保留该临时目录，不动默认配置。没有执行旧测试对默认存档的读写。

| 验证 | 改前 | 改后 |
| --- | --- | --- |
| `npm run typecheck` | 通过 | 通过 |
| `npm run build:web` | 498 个模块；有既存的大包提示 | 同左；HTML、CSS、JS 三个产物文件名及 SHA-256 全部一致 |
| Node 和 Python 语法、剧情 JSON | 通过；166 个 JSON 可解析 | 同左 |
| 隔离配置与失败处理 | 原版无专用配置守卫，未执行旧 GUI 测试 | 6 个可执行 Node 用例全过；另有 10 项独立模拟复核通过。夹具仅用临时目录和合成存档 |

本次不宣称通过真实 Windows / Electron GUI；没有访问真正的玩家配置或存档，也没下载或播放额外媒体。未实施 P1 或 P2，没有部署。

在仓库根目录复跑无需媒体或 Electron GUI 的验收：

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build:web
node --test tools/electron_test_profile.test.mjs
```

回滚代码（在包含此提交的干净分支上执行，不需要强推）：

```sh
git revert f100fc0514a0fc27faaf7c80c44b4253de360a7d
```

回滚后不应直接运行旧的 Electron GUI 测试，它们不具备该存档隔离。
