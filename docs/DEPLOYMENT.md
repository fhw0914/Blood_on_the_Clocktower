# 联机桌部署与维护

前端从 GitHub Pages 加载。创建房间、保存身份、私聊和同步投票由独立的 Cloudflare Worker 提供。主持人和朋友只需游戏网址。部署账户由维护者持有。

## 本地运行

安装 Node.js 24，在仓库根目录运行以下命令。

```sh
npm ci
npm run dev
```

浏览器打开 `http://localhost:5173`。Wrangler 在本机的 8787 端口模拟 Worker 和 Durable Objects，开发数据留在本地。要模拟不同玩家，请使用独立浏览器配置或独立隐私上下文。相同浏览器配置中的多个普通标签会共用当前席位的凭据。

```sh
npm run typecheck
npm test
npm run test:e2e
npm run build
```

前端构建产物在 `apps/web/dist/`。构建使用相对资源路径，邀请链接通过 `#/room/房间码` 定位，刷新请求仍由项目的 Pages 首页处理。

## 首次公开部署

1. 在仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。[仓库 Pages 设置](https://github.com/fhw0914/Blood_on_the_Clocktower/settings/pages)
2. 在自己的 Cloudflare 账户打开 **Workers & Pages**，确认希望使用的套餐和 `workers.dev` 子域名。首次使用时按页面提示设置子域名。本项目的房间服务名称为 `lantern-table-rooms`，默认绑定 SQLite-backed Durable Object 类 `Room`。如果目标账户中已经有其他项目使用同一 Worker 名称，请在首次部署前更换本项目的 Worker 名称，并在下一步设置新的公开 API 地址。[Cloudflare Workers 控制台](https://dash.cloudflare.com/?to=/:account/workers-and-pages) · [子域名说明](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
3. 取得目标账户的 Account ID，并以 **Edit Cloudflare Workers** 模板创建只授权该账户的 API token。在仓库 **Settings → Secrets and variables → Actions → Secrets** 分别创建下表的两个仓库 secret。令牌只填入对应的 secret 输入框。[仓库 Actions 设置](https://github.com/fhw0914/Blood_on_the_Clocktower/settings/secrets/actions) · [Cloudflare 授权说明](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)
4. 在 **Actions → Publish table → Run workflow** 选择 `main`。以后推送到 `main` 会自动执行检查和发布。请查看末尾的 **verify** 日志，确认实际网页、两个独立席位和 WSS 同步检测均通过，再把 **pages** 作业给出的网址发给朋友。[发布记录](https://github.com/fhw0914/Blood_on_the_Clocktower/actions/workflows/publish.yml)

| GitHub 设置 | 名称 | 用途 |
| --- | --- | --- |
| Actions secret | `CLOUDFLARE_API_TOKEN` | 在指定账户发布 Worker 和迁移 |
| Actions secret | `CLOUDFLARE_ACCOUNT_ID` | 指定 Worker 所属账户 |
| Actions variable，可选 | `VITE_API_BASE_URL` | 已部署房间服务的 HTTPS 地址，可使用自定义域名；默认取 Wrangler 本次发布输出中的实际地址 |

两个 secret 都留空时，工作流仍可发布前端。已经有运行中的服务时，只需填写公开变量 `VITE_API_BASE_URL` 即可将前端接入它。三项均为空时，网页可打开，房间操作会提示服务未配置。修改变量后需要重新运行 **Publish table**，因为前端地址在构建时写入。首次发布使用默认 Worker 名称以外的名称时，请明确填写公开变量。

正常发布会先执行类型检查、规则测试和本地联机测试，再检查 Pages 设置，发布配置好的后端，检测后端健康，构建并上传 Pages，最后从外网读取该版本的 JavaScript 入口。已配置后端时，末步先用两个独立席位建立 WSS 连接，发送一条公开消息，确认两端都收到并关闭测试房；再用六个独立的 Chromium 浏览器上下文从公开网址完成一局。浏览器测试使用一个桌面视口和五个手机尺寸视口。人工使用真实设备的验证情况见 [测试报告](TEST-REPORT.md)。

## 手动发布后端

维护者也可在自己的终端用浏览器登录 Cloudflare，选定项目账户后发布。这条路径适合希望在 GitHub 仅保存公开 API 地址的维护者。

```sh
npm ci
npx wrangler login
npx wrangler whoami
npm run deploy:server
```

把 Wrangler 输出的真实 HTTPS 地址填入 GitHub Actions variable `VITE_API_BASE_URL`，然后运行 **Publish table**。使用默认配置首次发布时，Wrangler 按 `apps/server/wrangler.toml` 中的迁移创建 SQLite 存储类和 `ROOMS` 绑定。默认允许来自 `https://fhw0914.github.io` 的浏览器请求。若改用自定义前端域名，应把该域名的 origin（协议与域名，必要时含端口）添加到生产 `ALLOWED_ORIGINS` 并重新部署 Worker。

## 验证与排查

| 现象 | 检查方式 |
| --- | --- |
| 工作流在 Configure Pages 停止 | 确认仓库的 Pages 来源为 GitHub Actions，再重新运行工作流 |
| Wrangler 认证失败 | 查看 Account ID 是否对应目标账户，检查令牌期限、账户范围和 Workers 编辑权限 |
| Wrangler 已发布但没有取得 API 地址 | 在仓库 Actions variable 写入本次部署的 HTTPS 地址，再运行 Publish table |
| 首页出现服务未配置 | 查看工作流 **build** 的摘要，配置公开 API 地址或两个 Cloudflare secrets 后重新发布 |
| 能加载页面，建房或重连失败 | 打开实际 API 地址的 `/health` 检查 `ok`；在浏览器网络面板核对请求来源、API 响应状态和 WSS 升级。若网络屏蔽 WSS，换网络复测 |
| 图片或脚本返回 404 | 从 Pages 作业记录复制实际网址，保留仓库名称的大小写和末尾斜线；核对构建时的 `VITE_BASE_PATH` |
| 短时间请求过多 | 稍后重试；若多个玩家共用校园或家庭网络，密集加入可能触发同一来源的准入节流 |

在已登录 Cloudflare 的维护终端运行 `npx wrangler tail --config apps/server/wrangler.toml` 查看实时错误。排查时记录时间和错误响应中的引用号。分享日志前请去除 Authorization、票据和私人内容。下列验证命令使用 Node 24，仅创建、关闭它自己的测试房。

```sh
PAGES_URL='实际游戏首页 HTTPS 地址' VITE_API_BASE_URL='实际 Worker HTTPS 地址' node .github/workflows/scripts/verify-public.mjs
```

## 房间清理、升级与回退

主持人关闭房间时，服务端立即清除私密数据并撤销入座凭据。默认情况下，已结束的对局或关闭后的房间码占位在 24 小时后清理；所有席位离线满 48 小时的房间由 Durable Object alarm 清理。新对局继续使用同一个房间码。可在生产 `wrangler.toml` 调整 `FINISHED_HOURS` 和 `IDLE_HOURS` 后重新部署。请保留既有房间的 Worker 名称、类名和存储迁移记录，确保发布后仍能恢复席位。

前后端一起修复时，在新提交中撤销有问题的改动并推送至 `main`，让同一工作流重新检查和发布兼容版本。仅前端需要回退时，可撤销相关前端改动。后端紧急回退可在 Cloudflare **Workers & Pages → lantern-table-rooms → Deployments** 选择仍兼容现有房间数据的历史版本。跨 Durable Object 类迁移时平台可能拒绝回退，应发布兼容存储格式的修复。代码回退不会恢复已清理的房间。[Cloudflare 回退说明](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)

## 额度

2026-12-02 查阅的官方文档列出，Workers Free 支持 SQLite-backed Durable Objects。Durable Objects 免费额度包括每天 100,000 个计算请求、13,000 GB-s 运行时长、500 万行读取、10 万行写入，以及账户 5 GB SQL 存储。免费日额度按 UTC 零点刷新，超额后相关操作可能失败。请在自己的控制台确认实际套餐、Workers 自身的限制和账户用量，再决定邀请规模。[Durable Objects 价格](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [Workers 限制](https://developers.cloudflare.com/workers/platform/limits/) · [GitHub Pages 发布流程](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
