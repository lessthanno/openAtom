<p align="center">
  <img src="web/public/brand/identity/mark.svg" alt="" width="72">
</p>
<h1 align="center">openAtom</h1>
<p align="center">一个可以自己部署的 AI 全栈应用开发工作台</p>
<p align="center"><a href="README.md">English</a> · <a href="#快速开始">快速开始</a> · <a href="#工作原理">工作原理</a> · <a href="#路线图">路线图</a> · <a href="#参与贡献">参与贡献</a> · <a href="LICENSE">MIT</a></p>

![openAtom 工作台首页，包含智能体需求输入框和应用模板](docs/openatom-cover.png)

用自然语言描述一个应用，和智能体确认方案，再到预览里直接试用。你可以接着对话修改应用，点开每次改动查看代码差异，也可以下载源码，换到自己的开发环境继续做。

工作台前后端独立运行。访客无需注册或填写密钥。**模型与沙箱费用由实例运营者承担。** 在本地启动工作台仍需连接 OpenRouter 和 E2B。只有将生成的应用发布到公网时才需要 Fly.io。

## 现在可以做什么

**描述需求 → 澄清细节 → 审批计划 → 编写代码 → 自动验证与修复 → 实时预览 → 多轮修改**

| 在工作台里 | 你可以做什么 |
| --- | --- |
| 创建项目 | 用自然语言描述全栈应用，输入 `@` 选择角色，回答问题，调整并批准计划。 |
| 跟进开发 | 实时查看执行进度，点击工具记录查看源码差异，在报告里核对检查结果。 |
| 试用与修改 | 切换桌面和手机宽度，在预览里实际操作。接着对话修改应用，再刷新检查效果。 |
| 保存工作 | 重新打开项目和对话，从已保存的源码恢复运行环境，或下载源码。 |
| 独立发布 | 配置 Fly.io 后，为生成的应用创建独立公网地址，也可以从工作台下线。 |

## 从一个小应用开始

[启动工作台](#快速开始)后，在首页试试这段需求。

> 给社区花园做一个种子登记工具。每袋种子记录品种名和抽屉编号，最新添加的排在最前，刷新后还能看到。写代码前先问我想要什么布局，列出计划，等我确认后再开始。

1. 回答问题，检查或调整计划，点击 **Approve and start**。展开对话里的执行步骤，可以看到智能体读了哪些文件、改了哪些代码。
2. 在 **Preview** 里新增一条记录，刷新页面，确认记录仍在。
3. 接着发送「增加一个按品种名排序的按钮，再点一次恢复按时间排序，保留原来的字段和数据」。
4. 点击对话里的文件名，在 **Code** 查看具体改动。切到 **Report** 查看检查结果，再回预览试试排序按钮。

你可以自由替换这段需求，也可以附上简短的 Markdown 或文本文件，或输入 `@` 选择参与的智能体。

## 快速开始

准备 Node.js 24（见 [`.nvmrc`](.nvmrc)）、pnpm 11.2.2、Docker Compose v2，以及 [OpenRouter](https://openrouter.ai/) 和 [E2B](https://e2b.dev/) 账号。以下命令在仓库根目录执行。

### 1. 安装与配置

```sh
git clone https://github.com/lessthanno/openAtom.git
cd openAtom
cp .env.example .env
pnpm install --frozen-lockfile
pnpm run build:packages
```

编辑根目录的 `.env`。使用仓库自带的 Compose 配置时，保留示例里的 MySQL 和 Redis 地址。

| 变量 | 填写方式 |
| --- | --- |
| `VISITOR_TOKEN_SECRET` | 至少 32 个字符的随机密钥，可在本机执行 `openssl rand -hex 32` 生成。请妥善保存，避免重启后失效。 |
| `OPENROUTER_API_KEY` | 需要能调用 [`.env.example`](.env.example) 中配置的模型。 |
| `E2B_API_KEY` | 使用拥有沙箱模板的账号创建的密钥。 |
| `E2B_TEMPLATE_ID` | 已有的兼容模板 ID，或下一步构建后输出的 ID。 |

密钥只放在服务端。不要把它们写进需求、生成的应用或前端包。终端已有的环境变量优先于 `.env`，空字符串也会覆盖文件配置。

### 2. 准备沙箱与数据库

已有用当前[应用脚手架](platform/e2b-sandbox/webapp-scaffold/)构建的兼容模板时，直接复用其 ID。否则执行一次以下命令，将依赖和 Chromium 预装到云端模板。构建可能产生费用。

```sh
pnpm --filter @atoms-demo/e2b-sandbox run build:template
```

将输出的 ID 填入 `E2B_TEMPLATE_ID`，再启动本地数据库并执行迁移。

```sh
docker compose up -d --wait
pnpm --filter @atoms-demo/service run db:generate
pnpm --filter @atoms-demo/service run db:deploy
```

### 3. 启动前后端

在两个终端中分别执行下面的命令。

```sh
pnpm --filter @atoms-demo/service run dev
```

```sh
pnpm --filter @atoms-demo/web run dev
```

打开[本地工作台](http://localhost:3600)。也可以查看 [API 健康状态](http://localhost:3601/api/health)和[开发环境接口文档](http://localhost:3601/api/docs)。健康检查只确认接口可访问，首次真实生成才会用到模型和沙箱服务。

## 工作原理

```mermaid
flowchart LR
  UI[Next.js Studio] <-->|HTTP / SSE| API[NestJS API]
  API --> H[Harness]
  H --> G[Genkit]
  G --> O[OpenRouter]
  API --> M[(MySQL)]
  API --> R[(Redis)]
  API --> E[E2B sandbox]
  E -->|Preview| UI
  API -. Publish .-> F[Fly.io]
```

| 模块 | 职责 |
| --- | --- |
| [web](web/) | Next.js 工作台、项目列表、问卷与审批、预览、Monaco 代码视图、检查报告 |
| [service](service/) | NestJS API、访客身份、SSE 进度、沙箱管理、保存与恢复、源码导出、发布 |
| [harness](harness/) | 智能体执行、检查点、验证与修复决策 |
| [应用脚手架](platform/e2b-sandbox/webapp-scaffold/) | Vite 和 React 前端、Hono 接口、内嵌 PGlite 数据库 |
| [packages](packages/) | 共享日志和交互组件 |

### 从模型输出到可运行的应用

**模型调用。** [Genkit 适配层](harness/src/llm/genkit-runtime.ts) 负责消息格式转换、流式输出和工具请求。[OpenRouter 接入层](harness/src/llm/genkit/transport.ts) 单独管理模型服务配置。调整模型时，构建流程可以保持不变。

**执行与修复。** [构建图](harness/src/builder/build-graph.ts) 定义各阶段的职责、产物和必需的检查。当前运行时按顺序执行各阶段，[检查点](harness/src/runtime/graph/checkpoint.ts) 记录进度和验证结果。检查失败时，[修复循环](service/src/modules/app/turn/repair-loop.ts) 把具体错误反馈给智能体。若代码没有变化且相同错误再次出现，系统会停下，避免继续消耗模型额度。

**隔离环境。** [E2B 模板](platform/e2b-sandbox/build.mts) 预装应用脚手架、npm 依赖、Chromium 和 Playwright Core。新工作区可以直接使用同一套工具，减少反复安装的时间。生成的代码在沙箱里执行，供应商密钥留在服务端。

### 为什么移除了版本管理

早期工作台支持查看、独立预览和恢复历史版本。我们用同一个旧版 Next.js 应用做了两次测试，从请求加载到可以点击查看，首次构建耗时 **47.0 秒**，换一个沙箱命中构建缓存后耗时 **9.4 秒**。这两个数字只反映该应用的历史预览过程，不能代表当前 Vite 脚手架的生成速度。

缓存缩短了重复访问的等待时间，但首次打开仍要构建，每次独立预览也会占用沙箱。我们因此移除了历史版本浏览和回滚，保留当前工作区的源码保存、运行环境恢复和每轮文件差异。

### 数据与源码

**刷新后保留什么？** 工作台把项目、源码快照和预览数据备份保存在 MySQL。Redis 负责短期事件、锁和配额。生成应用的业务记录写入自己的 PGlite 数据库。沙箱到期后，恢复取决于最近一次成功备份。线上应用使用独立的 Fly 数据卷，预览记录不会自动复制到线上。

**怎样判断生成完成？** 服务会检查代码，在浏览器里操作应用声明的交互，并按需验证写入和刷新后的读取。检查失败时，智能体可以根据错误继续修复。报告只覆盖已执行的检查，正式使用前还要验证自己的业务场景。

**怎样带走源码？** 在 **Code → Export project** 下载最近保存的源码归档。它不包含运行中的数据库和已安装依赖。请先检查生成的代码与安装脚本，在隔离环境中运行。目录结构和运行命令见[脚手架说明](platform/e2b-sandbox/webapp-scaffold/README.md)。

## 自托管与费用

- **部署工作台**　[生产环境 Compose](deploy/docker-compose.yml) 包含 Caddy、前后端、MySQL 和 Redis。将[部署配置示例](deploy/.env.example)复制到 `deploy/.env`，填写域名、服务密钥及数据库密码，在 `deploy/` 下执行 `docker compose up -d --build`。请备份数据卷和访客签名密钥。
- **发布生成的应用**　在服务端安装 `flyctl`（服务镜像已包含），配置 `FLY_API_TOKEN`、`FLY_ORG_SLUG` 和 `FLY_REGION`（默认 `iad`），重启服务后使用 **Publish**。发布会创建公网资源，可能产生费用。使用 **Unpublish** 移除部署前先备份线上数据。
- **访客身份**　项目访问依赖浏览器保存的签名令牌，有效期 30 天。换浏览器或清除站点数据可能失去访问权。重要项目请及时导出。处理团队私有数据前，应另加访问控制。
- **用量限制**　[默认配置](service/src/config/limits.ts)为每位访客每天 10 轮、全站每天 60 轮、最多两个并发构建。开放访问前请在供应商侧另设预算上限。

## 常见问题

| 现象 | 优先检查 |
| --- | --- |
| 首页无法连接服务 | 查看健康接口，确认 `API_CORS_ORIGINS` 包含当前前端地址。 |
| 数据库迁移失败 | 执行 `docker compose ps`，确认 MySQL 的 3316 和 Redis 的 6390 端口可用。 |
| 新沙箱无法启动预览 | 核对模板 ID、账号与脚手架版本。脚手架依赖变更后重新构建模板。 |
| 修改配置后没有生效 | 检查终端里是否存在同名变量，清理旧配置后重启服务。 |
| 发布不可用 | 检查服务端 Fly 配置。生成、预览和源码导出可以单独使用。 |

## 路线图

我们希望把 openAtom 做成个人智能体可以调用的应用开发服务。比如，你在聊天里提出改动，在手机上确认方案，回到电脑后打开工作台审阅代码并发布。跨端切换时，项目应保留原始需求、已经做出的决定和验证结果。应用上线后，下一步是让有相同需求的人能通过搜索找到它。

以下是计划中的工作，优先级表示投入顺序。表中的第三方接入仍在规划中。

| 优先级 | 方向 | 下一步 |
| --- | --- | --- |
| P0 | 生成质量与稳定性 | 补齐构建中断、验证失败、沙箱切换后恢复数据等场景的回归测试。 |
| P0 | 性能与成本 | 分阶段记录耗时和模型用量。只有输入和环境匹配时，才复用依赖和验证结果。 |
| P0 | 项目共享上下文 | 在项目权限范围内，让多个智能体共享需求、代码结构、关键决策和待办事项。 |
| P1 | 个人智能体与即时通信 | 探索通过 API、MCP 和 Skills 接入 Grok Bot、Dots、Muse 等个人智能体。先打通 WhatsApp 提需求、批准计划和接收预览的流程，再评估 Telegram 和 iMessage。 |
| P1 | 可视化编辑与交付 | 选中预览里的元素后定位源码、展示拟议改动，为已发布应用增加自定义域名。 |
| P1 | 搜索可见性（SEO / GEO） | 生成可编辑的页面元信息、结构化数据和可抓取内容，帮助搜索引擎和 AI 搜索理解已发布的页面。 |
| P2 | 轻量历史记录 | 优先用源码快照和静态产物展示历史，仅在需要实际交互时启动沙箱。 |

## 参与贡献

从 `main` 创建分支。行为变更请附可复现的需求或测试用例。界面改动请使用示例数据，附上桌面和窄屏截图。提交拉取请求前运行以下检查。

```sh
pnpm run type-check
pnpm test
```

[CI](.github/workflows/ci.yml) 会检查拉取请求，常规推送到 `main` 还会将容器镜像发布到 GHCR。请勿在议题或拉取请求中提交密钥、访客令牌、项目数据或私人日志。

欢迎改进沙箱冷启动、恢复失败诊断和应用数据导出体验。

## 许可与来源

[MIT](LICENSE) © X-Agent contributors。构建流程、智能体循环、沙箱运行时和工作台源自 XAgent。openAtom 是独立项目，与 Atoms 和 atoms.dev 无隶属关系。
