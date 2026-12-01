# 暮港议事厅 · Dusk Harbor

朋友自带剧本的中英文联机主持桌。一名主持人邀请 5–15 位玩家，在手机或电脑上秘密发牌、讨论、提问和投票。每个人在自己的设备上操作，主持人负责解释能力、推进阶段和宣布结果。

## 开一局

1. 在大厅输入昵称，点击 **创建私人房间**。点击 **邀请朋友**，把邀请链接发给玩家。
2. 玩家打开链接，输入各自的昵称并点击 **准备就绪**。主持人确认人数、座次，在 **剧本与私信** 中填写自定义角色卡。
3. 选择按座位分配或洗牌，确认秘密发放。玩家在 **我的手牌** 查看并遮挡自己的身份。
4. 使用 **主持管理** 设置阶段、记录裁定、发起表决。主持人可单独发送信息卡或问题。表决关闭后，全桌看到赞成和反对的总数。
5. 主持人填写结局。可在同一房间重开，新一局沿用席位并清空上一局的数据。

邀请链接只定位房间。恢复密钥可接回一个席位，换设备时仅私下使用。全局没有预置商业剧本、专属角色文本、自动夜序或语音服务。

## 本地运行

使用 Node.js 24，在仓库根目录执行以下命令。

```sh
npm ci
npm run dev
```

打开 http://localhost:5173 。该命令同时启动 Vite 和本地 Cloudflare Worker，开发服务器将 `/room-api` 转发到本地房间服务。生产部署使用 Pages 网站与独立的 HTTPS/WSS 后端。GitHub Actions 发布成功后的 **Publish table → pages** 环境链接是实际游戏入口。

```sh
npm run typecheck
npm test
npm run test:e2e
npm run build
```

## 文档

| 文件 | 内容 |
| --- | --- |
| [主持与玩家指南](docs/HOST-GUIDE.md) | 中英文操作、换设备及同房重开 |
| [架构](docs/ARCHITECTURE.md) | 权限投影、秘密信息、WebSocket 与 SQLite 恢复 |
| [部署](docs/DEPLOYMENT.md) | GitHub Pages 与 Cloudflare 首次发布、变量、费用、更新及回退 |
| [测试记录](docs/TEST-REPORT.md) | 已运行的场景、测试指令及尚待实测的环境 |
| [美术来源](docs/ASSET-SOURCES.md) | 原创插画与界面图标 |

## English

Dusk Harbor is a bilingual private table for a host and 5–15 players bringing their own script. Create a room, share the invitation, seat the players and deal your custom cards. The host handles rules and outcomes. The room service controls who can see each card, message and private answer. See the bilingual host guide for a complete round.
