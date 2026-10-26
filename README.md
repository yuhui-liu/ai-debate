# 对谈 · AI Dialogue

本地运行的双 LLM 对话工作区。前端使用 React、TypeScript、Vite、Tailwind CSS 和 shadcn/ui 组件，后端使用 Go `net/http` 和 SQLite。

## 启动

需要 Go 1.26+、Node.js 22+（建议 22.12+）及 npm。在项目根目录运行：

```sh
make install
make build
make run
```

打开 http://127.0.0.1:8080 。终端按 `Ctrl+C` 停止后端。也可在构建后从项目根目录运行 `./bin/ai-dialogue`，无需额外 Node 服务；前端文件从 `web/dist` 读取。

开发时分别在两个终端执行：

```sh
make dev-api
```

```sh
make dev-web
```

打开 Vite 输出的本地地址（默认 http://127.0.0.1:5173）。Vite 将 `/api` 请求代理到 Go 后端。两个终端分别按 `Ctrl+C` 停止。

## 使用

1. 点击「默认模型配置」，分别填写双方的 Base URL、模型名、API Key 和 system 提示词，然后保存。
2. Base URL 填到 API 前缀，例如 `https://api.example.com/v1`；后端会追加 `/chat/completions`。兼容的本地模型服务可以不填 Key。
3. 输入可选的开场消息和 1–100 轮，开始对话。留空时 A 根据自己的角色设定主动开场。
4. 每轮 A、B 各发言一次，按顺序生成并流式显示。双方只看到公开历史及自己的 system 提示词。
5. 「完成当前发言后停止」保留当前请求继续生成，完整保存当前发言后停止，不再调用下一方。等待期间不能启动新的运行；请求失败或超时则按错误处理。
6. 停止或完成后，设置追加轮数并继续。追加 N 轮表示再生成 2N 次发言。部分发言会进入后续上下文，由另一方接话；没有收到文字则仍由原方发言。
7. 左侧查看历史。桌面端可用标题左侧的按钮折叠或展开侧边栏，浏览器会记住折叠状态。手机窄屏使用顶部会话选择框。点击对话者卡片的设置图标可查看本场配置。
8. 点击当前对话标题旁的铅笔按钮可修改标题（1–100 个字符，自动去除首尾空白）。保存后同步更新历史列表和手机会话选择框，刷新或重启后保留；生成过程中也可修改，不影响对话内容及进度。
9. 点击当前对话右上角的「导出」（手机端为下载图标），选择 UTF-8 Markdown（`.md`）或 JSON（`.json`）。两种格式均包含标题、创建/导出时间、状态、双方模型名称、开场消息及按顺序排列的全部发言，保留 Markdown 和 LaTeX 原文。生成中也可导出页面已接收的内容，未完成或中断的发言会保留相应状态；后续内容需重新导出。连接配置（包括 API Key、Base URL）及私有 system 提示词不随文件导出。

新建会话会保存双方配置快照。已有会话的模型、Key 和提示词固定；修改默认配置只影响新会话。Key 输入留空表示保留原 Key（第一版没有清空已保存 Key 的按钮）。不支持编辑已有发言、裁判评分、总结、文件附件或非 Chat Completions 协议。

### JSON 导出结构

JSON 使用两空格缩进。顶层 `schemaVersion` 为 `1`，`exportedAt` 为 ISO 8601 导出时间；`session` 包含 `id`、`title`、`createdAt`、`status`、`opening`、`participants` 和 `messages`。

- `participants`：按 A、B 顺序排列，每项包含 `id`（`"A"` 或 `"B"`）和 `model`。
- `messages`：按发言顺序排列，每项包含从 1 开始的 `sequence`、`speaker`（对应参与者 ID）、原始 `text` 和 `status`（`complete`、`streaming` 或 `interrupted`）。换行、引号和 LaTeX 反斜杠经过 JSON 转义，解析后恢复原文；空消息保留空字符串。
- `session.status` 保留程序状态值：`idle`、`running`、`stopping`、`stopped`、`completed` 或 `error`。开场消息单独保存在 `opening`，没有时为空字符串；尚无发言时 `messages` 为空数组。

## 持久化和运行行为

- 默认数据库：`data/dialogue.db`，包含配置、会话快照和消息。可以用 `DIALOGUE_DB=/absolute/path/dialogue.db` 改变位置。
- SQLite 使用单条应用状态 JSON 持久化，适用于本地小规模使用；流式增量也写入数据库。大规模或超长历史需要后续拆表及增量查询优化。
- API Key **明文保存在本机数据库**，数据库权限设为 `0600`；读取 API 不返回原始密钥。数据库目录已加入 `.gitignore`。请勿公开或分享数据库文件。
- 页面刷新或关闭不会停止后台生成，重新打开会同步当前状态。需要停止时使用停止按钮。
- 后端重启后将未完成生成标为中断，不自动续跑。
- 模型错误、断流和超时会暂停运行，不自动重试。已收到的部分文本保留。
- 每次调用携带完整历史，长对话可能超出模型上下文限制。单次模型请求超时为 10 分钟。
- 服务只监听 `127.0.0.1:8080`，并校验 Host 和 Origin。此版本不包含登录，面向本机使用。
- 前端通过 SSE 接收状态快照，自动重连；使用 Markdown 渲染模型输出（标题、列表、引用、代码块、GFM 表格及任务列表），不执行模型返回的原始 HTML。流式与历史消息均支持，存储及后续模型上下文保留原文。
- 数学公式使用 KaTeX 渲染，支持 `\(...\)` / `$...$` 行内公式和 `\[...\]` / `$$` 独立公式（美元符号块的起止 `$$` 各占一行）。支持多行 LaTeX、列表和引用中的公式；代码中的分隔符保持原样，较宽的独立公式可横向滚动。样式和字体随前端打包，无需外部 CDN。

## 验证

```sh
make test
```

Go 测试使用临时 SQLite 和模拟 SSE 模型服务，验证交替顺序、上下文角色映射、配置隔离、完成当前请求后停止、续聊、重启恢复、协议错误、密钥脱敏及来源校验。无需真实 API Key，不产生模型费用。

前端回归测试验证公式分隔符、多行及嵌套 Markdown、代码和转义保护、流式片段、错误公式回退与安全链接，以及导出的内容顺序、原文保留、未完成状态、配置排除和文件名处理；也可单独执行 `cd web && npm test`。`make test` 同时执行前端测试和生产构建。

## 目录

```text
cmd/server/                 Go API、模型调用、SQLite 持久化及测试
web/src/main.tsx            对话工作区和配置面板
web/src/components/ui/      官方 shadcn/ui CLI 下载的组件源码
web/src/index.css           Tailwind 主题及响应式样式
web/components.json         shadcn 配置
```

## shadcn/ui 组件来源

前端基础组件通过 [官方 CLI](https://ui.shadcn.com/docs/cli) 从官方 registry 下载，使用 new-york 风格和 [Neutral 主题](https://ui.shadcn.com/r/colors/neutral.json)。Button、Input、Textarea、Dialog、Select、Card、Badge、Avatar、Label、Separator 和 Alert 均实际用于页面。组件保存在 `web/src/components/ui/`，保持 CLI 下载的源码；布局在业务组件中通过 Tailwind 类组合。

`web/shadcn-provenance.json` 记录此次 CLI 版本、安装命令和组件 SHA-256。基础样式通过 `shadcn add style` 安装，颜色变量直接取自官方 Neutral 主题。`components.json` 可用于后续添加组件。
