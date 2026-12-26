<p align="center">
  <img src="assets/logo.svg" alt="Codex Live Logo" width="84" height="84" />
</p>

<h1 align="center">Antigravity Codex Live</h1>

<p align="center">
  <strong>研究牲科研最佳搭配：哈基米当大脑，GPT/Codex 干重活 —— 告别「人肉传话工具人」，龙语自动翻译，100% 走双订阅周额度、零额外 API 费用。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="#为什么做这个插件写给被折磨的研究牲--开发者">为什么做这个？</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#推荐的双-agent-协作规范防回声室与防踩坑">协作规范</a> ·
  <a href="#工作区配置必看">工作区配置</a> ·
  <a href="#安全边界与透明性">安全与透明</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.5-339933?logo=node.js&logoColor=white" alt="Node.js >= 22.5" />
  <img src="https://img.shields.io/badge/运行时依赖-0-2563EB" alt="零运行时依赖" />
  <img src="https://img.shields.io/badge/额外_API_费用-%240_(双订阅周额度)-10B981" alt="零额外 API 费用" />
  <img src="https://img.shields.io/badge/平台-Windows_(已实测)_%7C_macOS_%26_Linux_(未实测)-64748B" alt="平台支持" />
  <img src="https://img.shields.io/badge/License-MIT-F59E0B" alt="MIT 协议" />
</p>

---

<p align="center">
  <img src="assets/preview-showcase.png" alt="Codex Live 侧边栏实机效果（深色英文 / 浅色中文）" width="920" />
</p>

> [!IMPORTANT]
> **强烈建议：两端打开同一个工作区效果最佳！** 请在 **Antigravity** 和 **Codex** 中打开/注册**同一个项目目录**，这样两边共享同一套代码、Git 状态和 `AGENTS.md`，且在侧边栏点一下 Codex 修改过的文件就能直接在 Antigravity 里打开。  
> **具体工作区完全由你自定义：** 仓库不含任何写死的个人路径，既支持自动读取 Codex 桌面端已注册工作区，也支持通过 `workspaces.json` 或环境变量自由配置。

---

## 为什么做这个插件？（写给被折磨的研究牲 & 开发者）

如果你做科研 / 写论文 / 跑实验 / 肝工程时，每天也在 **Antigravity（Gemini / 哈基米）** 和 **OpenAI Codex（GPT）** 之间来回切屏，下面这些痛点你一定秒懂：

- **不想再当两个 AI 之间的「人肉传话工具人」了！**  
  以前每天的工作流就是：在哈基米这边聊完思路 → 复制去喂给 Codex 写代码跑实验 → 等 Codex 吐出一大坨报错和日志 → 再手动复制回哈基米分析……来回复制粘贴几十趟，人比显卡还累。
- **「哈基米当大脑，GPT 干重活」，才是研究牲最顺手的科研搭配：**  
  哈基米擅长查文献、破题、聊架构、做对比和把复杂结论讲成人话；Codex 擅长一头扎进代码库改代码、跑编译、调报错、跑通回归实验。各干各最擅长的，效率直接翻倍。
- **Codex 吐的「龙语」需要哈基米翻译，但原始证据绝不能丢：**  
  Codex 干完活吐出来的技术回执经常像密密麻麻的「龙语」——信息密度爆炸但看得头大。装上这个插件后，哈基米会自动帮你把龙语翻译成清晰人话和决策建议；与此同时，右侧 **Codex Live 侧边栏** 会把 Codex 的**原话、每条命令、退出码、改动文件和报错无损直播**给你看，既省脑子，又不怕被摘要糊弄。
- **市面上的多 Agent 协作框架：又太复杂，又怕不安全：**  
  配守护进程、消息队列、API 转发、放一堆 Agent 在你快截稿的论文/实验仓库里黑盒乱改——门槛高不说，万一删错数据、污染环境，心态直接崩掉。所以我们刻意克制：**目前就专注把「双 Agent（Antigravity ↔ Codex）」做到极致简单、严格工作区隔离、全程透明随时能点「中止」**。
- **因为 Codex 更新后 `exec` 直接支持走订阅周额度，穷学生完全零额外 API 账单！**  
  以前搞多 Agent 联动动不动就要买按 Token 计费的 API Key；现在 Codex CLI 的 `codex exec` 直接复用你本机已有的 **ChatGPT 订阅周额度（5 小时 + 7 天窗口）**，加上 Antigravity 自己的订阅，整套双 Agent 协作 **100% 走自己两个订阅的周额度，不花一分额外 API 钱**，侧边栏顶部还实时盯着你的额度余量！

### 方案对比

| 协作方式 | 部署复杂度 | 额外 API 费用 | 过程可见性 | 工作区安全性 |
| :--- | :---: | :---: | :---: | :---: |
| **手动来回复制粘贴** | 低 | ¥0 | 手动切窗口 | 手动把控 |
| **重型多 Agent 框架 / Swarm** | 高（守护进程 / 队列 / 密钥） | 按 Token 烧 API | 常沦为黑盒日志 | 权限往往过宽 |
| **Antigravity Codex Live（本项目）** | **单插件，0 运行时依赖** | **¥0（双订阅周额度直跑）** | **原生侧边栏实时直播 + 无损原话** | **严格工作区白名单 + 只读隔离** |

---

## 核心特性

- **一体化 Antigravity 插件，开箱即用：** 把 MCP 桥接服务（`bridge/server.mjs`）、原生侧边栏 UI（`viewer/server.mjs` + 预编译 `dist/app.html`）与双 Agent 协作规则（`rules/AGENTS.md`）打包成单一插件，全程使用 `${PLUGIN_ROOT}` 与 `${PLUGIN_DATA}`，零写死路径。
- **回复优先 + 侧边栏直接对话（Codex Live）：**
  - **侧边栏直接给 Codex 发消息 / 新建频道：** 底部内置输入框（`Ctrl+Enter` 直接发送）、`工作区可写 / 只读` 沙箱切换与顶栏 `+` 新建频道（可选已注册工作区或只读隔离区）。就算主对话模型偶发 5h 冷却，也能直接在侧边栏跟 Codex 续聊，且记录实时同步到 `bridge.db`，随时可一键让哈基米复核。
  - **时间线过程直播：** 按时间顺序交错展示 Codex 过程汇报（commentary）、可折叠命令分组（点击看完整命令与标准输出）、**高亮自动展开失败步骤**、可点击跳转的改动文件列表、以及最终 Markdown 回复。
  - **存活探针 + 一键中止：** 实时显示 Codex 进程 PID 存活状态、上次活动时间、最近 4 行输出快照，卡死或跑偏时可直接在侧边栏点击 **中止**。
  - **实时订阅额度与模型直切：** 通过 Codex CLI 官方 `app-server`（`account/rateLimits/read`，零 Token 消耗，离线自动降级到本地日志）实时展示 **5h 剩余 / 7d 周额度剩余 / 上下文占用 %**，点击模型胶囊即可切换默认模型与思考程度（`low` / `medium` / `high` / `xhigh`），自动原子写入 `~/.codex/config.toml`、下轮生效。
  - **一键回传 Antigravity：** 每轮卡片底部提供 `复制原话`、`附到下条`、`AGY 复核` 按钮，随时让哈基米独立复核 Codex 的结论并翻译成大白话。
  - **中英文双语 + 跟随宿主明暗主题：** 自动适配 Antigravity 深色/浅色主题和系统语言，顶栏支持一键切换 `中文 / EN`。
- **省 Token 又无损排雷：** 默认以 `detail_level="findings"` 读取 Codex 回执（完整最终回复 + 自动筛出的异常/警告/踩坑汇报与真实失败命令），不把流水账塞爆上下文，也绝不漏掉 Codex 发现的 bug。
- **严格工作区隔离：** 明确区分「工作区内（默认 `workspace-write`）」与「非工作区（默认落到独立隔离目录且 `read-only`）」，同一频道严禁跨工作区混用。
- **可选同步到 Codex 桌面端：** 如希望在 Codex Desktop 客户端里也直接看到对话记录，可用 `codex_bind_session` 把桥接频道绑定到已有桌面端会话 UUID。

---

## 工作原理

```mermaid
flowchart LR
    User["你在 Antigravity 主对话"] --> AGY["Antigravity（大脑 · 翻译 · 复核）"]
    AGY -->|"MCP stdio: codex_ask / codex_sessions"| Bridge["bridge/server.mjs（零依赖 Node）"]
    Bridge -->|"codex exec --json（走本机订阅周额度）"| Codex["本地 OpenAI Codex CLI"]
    Bridge -->|"SQLite WAL + JSONL 日志"| DB["${PLUGIN_DATA}/bridge.db & jobs/*.jsonl"]
    DB -->|"只读实时轮询"| Viewer["viewer/server.mjs（MCP App）"]
    CodexHome["~/.codex/（config.toml · sessions · state_5.sqlite）"] -.->|"读取额度 / 模型 / 工作区"| Viewer
    CodexHome -.->|"读取工作区 / 桌面端会话"| Bridge
    Viewer -->|"隔离 iframe (ui://codex-live/app.html)"| Pane["Codex Live 侧边栏（时间线 · 额度 · 中止 · 复核）"]
    Pane -->|"附到下条 / 一键让 AGY 复核"| AGY
```

---

## 快速开始

### 环境要求

- **Google Antigravity**（桌面客户端或 IDE，支持插件与 MCP App）
- **Node.js `>= 22.5.0`**（直接使用内置 `node:sqlite`，运行时**零 `npm install`**）
- **本地 OpenAI Codex CLI**（`@openai/codex` 或 Codex 桌面端），并已登录你的 ChatGPT 订阅账号：
  ```bash
  npm install -g @openai/codex
  codex login
  ```

> [!NOTE]
> **跨系统实测说明：** 当前版本仅在 **Windows（Node.js v24.15.0）** 上完成了真机实测（11/11 自动化测试与 Antigravity + Codex 实机联调）。**macOS 与 Linux** 虽已编写跨平台代码与 `scripts/install.sh` 并通过静态/单元测试检查，但**尚未在真实 macOS / Linux 机器上实测**，欢迎 Mac/Linux 用户试用后提 Issue 或 PR 反馈！

### 方式一：一键脚本安装（推荐）

克隆本仓库后运行对应系统的安装脚本，会自动安装到 `~/.gemini/config/plugins/codex-live` 并执行 `doctor.mjs` 自检。

**Windows（PowerShell）：**
```powershell
git clone https://github.com/Wangxuxu-ben/antigravity-codex-live-plugins-.git
cd antigravity-codex-live-plugins-
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

**macOS / Linux：**
```bash
git clone https://github.com/Wangxuxu-ben/antigravity-codex-live-plugins-.git
cd antigravity-codex-live-plugins-
bash ./scripts/install.sh
```

### 方式二：手动安装

直接将本仓库复制到 Antigravity 插件目录：
- **Windows：** `%USERPROFILE%\.gemini\config\plugins\codex-live`
- **macOS / Linux：** `~/.gemini/config/plugins/codex-live`

然后运行零依赖自检脚本验证环境：
```bash
node scripts/doctor.mjs
```

> [!TIP]
> 安装后在 Antigravity 的 **Plugins / Customizations** 页面确认启用 **Codex Live**（若新目录未立即出现在菜单中，重启一次 Antigravity 即可）。随后点击右上角侧边栏 **`+`** 菜单或左侧全局栏即可打开 **Codex Live**！

---

## 日常怎么调 Codex？（3 种用法）

装好插件后，内置协作规则 [rules/AGENTS.md](rules/AGENTS.md) 会自动教会 Antigravity 怎么调度本地 Codex，你不需要手写任何命令：

1. **在 Antigravity 主对话里直接说人话派活（最常用）**：
   - 第一次用某个项目时，直接说：`「先用 codex_sessions 检查我的工作区，然后在当前项目开个频道让 Codex 排查一下这个报错并跑完测试」`。
   - 后续在同一项目里直接说：`「让 Codex 接着改」「把刚才的结果让 Codex 用 high 深度再复核一遍」`，Antigravity 会自动调用 `codex_ask` 并把 Codex 吐出来的「龙语」翻译成人话给你看。
2. **在右侧 Codex Live 侧边栏直接给 Codex 发消息**：
   - 点顶栏 **`+`** 新建频道（选一个已注册工作区或只读隔离区），或在下拉框选好已有频道，直接在侧边栏最底部输入框敲任务按 **`Ctrl+Enter`** 发送，不走主对话模型也能直接调 Codex。
3. **随时切模型与思考程度**：
   - 点侧边栏顶部的模型胶囊（如 `GPT-5.3 Codex · high`）即可修改全局默认配置（写入 `~/.codex/config.toml`，下轮生效），或在派活时直接口头指定 `low / medium / high / xhigh`。

### 为什么在 Codex / ChatGPT 客户端里看不到桥接记录？怎么找回或接管？

> [!NOTE]
> **这是正常现象，不是丢记录：** 桥接器默认通过 `codex exec` 无头模式调用本地 Codex，这类会话在 `~/.codex/state_5.sqlite` 中标记为 `source = 'exec'`；而 **Codex 桌面端客户端默认只展示自己创建的 `source = 'vscode'` 会话**，因此默认不会出现在 Codex 客户端左侧列表里——但所有完整过程、命令、回复都实时显示在 **Antigravity 的 Codex Live 侧边栏**，同时完整保存在本地 `~/.codex/sessions/` 与 `${PLUGIN_DATA}/transcripts/` 下。

如果你确实想把某次桥接对话搬回 Codex 那边继续干，有 **3 种方式**：

- **方式 A（在 Codex 桌面端直接让它恢复接手）**：从 Antigravity 调一次 `codex_sessions`（或看侧边栏/日志）拿到 `codex_thread_id`，在 Codex 桌面端同一工作区里直接跟它说**「帮我恢复并接续这个会话 `<codex_thread_id>`（或读取对应的 rollout / transcript 记录）」**，Codex 就能直接把历史上下文和改动全读出来接着干。
- **方式 B（终端一行命令原生无缝续聊）**：在项目终端直接运行：
  ```bash
  codex resume <codex_thread_id>
  ```
  即可按原生 CLI 交互界面完整恢复整个上下文。
- **方式 C（想一开始就在 Codex 桌面端列表里直接看见）**：先在 Codex 桌面端对应工作区新建一个对话，然后在 Antigravity 里说**「把频道 `xxx` 绑定到我刚才新建的那个 Codex 桌面端会话」**（触发 `codex_bind_session`），之后每次派发都会直接续写到那个桌面端会话里。

---

## 推荐的双 Agent 协作规范（防回声室与防踩坑）

光把两个 Agent 连起来还不够——没有协作规矩，两个 AI 很容易互相吹捧带偏方向、塞爆上下文或同时改坏同一个文件。我们把在真实科研与工程中打磨出来的协作铁律，整理成了完整指南 + 可直接复制进自己项目的 `AGENTS.md` 模板：

👉 **[查看完整《双 Agent 科研与工程协作指南》与 `AGENTS.md` 模板（`docs/WORKFLOW.zh-CN.md`）](docs/WORKFLOW.zh-CN.md)**

核心亮点速览：
- **重大立项前的「反锚定盲评碰撞」**：大改方向或跑重实验前，先由 Antigravity 把问题、约束分类和客观证据发给 Codex——**刻意隐藏自己偏好的设计**，让 Codex 独立给出上限判断与替代方案后再合议，彻底打破双 AI 回声室。
- **三类约束拆解 + 上限先行 & 最小判别探针**：严格区分「物理/算法本质约束」「用户规定」与「旧代码继承约束」，耗时任务前先跑最小低成本探针，上限封死不盲目加码。
- **反谄媚、防圆故事、逐条核对排雷**：区分实测、估算与假设，不拿历史投入为错误路线圆故事；默认 `detail_level="findings"` 省 Token 读取，且必须正面回应 Codex 发现的每一个 Bug 与异常。
- **同工作区「单写入者保护」+ 不可变实验留证**：同一文件/实验目录同时只由一个会话写入；历史基线只读，新实验配精简 `RESULT.md`（成败都留证）。

---

## 工作区配置（必看）

为了避免误改无关项目，新建桥接频道时必须显式声明该会话属于**已注册工作区**（`in_workspace: true`）还是**工作区外**（`in_workspace: false`，默认 `read-only`）。

本插件会自动合并以下三种工作区来源，按你的习惯任选其一即可：

1. **自动发现 Codex 桌面端工作区（零配置）：** 只要你在 Codex Desktop 里添加过项目目录，插件会自动只读 `~/.codex/state_5.sqlite` 识别全部工作区。
2. **自定义 `workspaces.json`（纯 CLI 用户首选）：** 复制 [`workspaces.example.json`](workspaces.example.json) 为 `workspaces.json` 放到插件数据目录（或插件根目录）：
   ```json
   {
     "workspaces": [
       { "name": "my-web-app", "path": "/Users/you/code/my-web-app" },
       { "name": "my-project", "path": "D:\\Projects\\my-project" }
     ]
   }
   ```
3. **环境变量配置：** 在 `mcp_config.json` -> `mcpServers.bridge.env` 中设置 `CODEX_BRIDGE_WORKSPACES`（用系统路径分隔符分隔多个路径，或传 JSON 数组）或 `CODEX_BRIDGE_WORKSPACES_FILE`。

> [!NOTE]
> **同工作区最佳体验：** 请确保 Antigravity 打开的工作区目录与你在 Codex 里注册的工作区目录**保持一致**，这样两边才能共享同一份代码与 `AGENTS.md`，侧边栏里的改动文件链接才能一键跳转打开。

---

## 安全边界与透明性

- **100% 纯本地运行：** 无云端中转、无遥测上报、无第三方代理；全部通信基于本地 stdio JSON-RPC 与本地 SQLite WAL。
- **防命令注入：** 直接以参数数组启动本地 Codex 可执行文件（`shell: false`），不经过 shell 拼接。
- **硬性工作区隔离：** 同一频道严禁混用工作区内/外会话；非工作区默认只读沙箱且落在独立临时目录，绝不污染真实项目。
- **受控进程中止：** 侧边栏的「中止」按钮只会向 `bridge.db` 中明确记录为 `running` 的任务 PID 发送终止信号，无法误杀无关进程。
- **极简写入面：** 仅向 `${PLUGIN_DATA}` 写入桥接日志与数据库；仅在你在侧边栏主动切换模型/思考程度时，才原子更新 `~/.codex/config.toml` 的 `model` 与 `model_reasoning_effort`。

---

## 当前限制与定位说明

我们坚持把能力边界讲清楚，不画大饼：

- **目前限定为「双 Agent 协作」（Antigravity ↔ Codex）：** 本插件刻意聚焦在「哈基米 + GPT」这两个主力 Agent 的深度配合，不试图做成大而全的多 Agent 编排平台。
- **仍受限于双方各自的订阅周额度：** 通过 `codex exec` 调用不会产生额外 API 费用，但会正常消耗你的 ChatGPT 5 小时 / 7 天订阅额度（侧边栏顶部可实时监控余量）。
- **其他系统尚未实测（仅 Windows 真机验证）：** 目前全部实机验证与安装脚本测试均在 Windows 下完成；macOS / Linux 的安装脚本（`scripts/install.sh`）与 POSIX 路径/CLI 自动发现尚未在真实 macOS / Linux 环境实跑，如遇兼容问题欢迎反馈。
- **需要 Node.js `>= 22.5.0`：** 依赖 Node 内置 `node:sqlite` 以实现零外部依赖。
- **无头执行审批策略：** 为避免后台 `codex exec` 卡死在交互式确认弹窗，桥接器会在所选沙箱（`workspace-write` 或 `read-only`）下传 `approval_policy="never"`；请配合严格的工作区白名单与 Git 版本控制使用。

---

## 本地开发与测试

仅在修改 `viewer/ui-src/` 前端代码后需要重新打包单文件 `viewer/dist/app.html`：

```bash
cd viewer/ui-src
npm install
npm run build
```

运行自动化测试与环境自检：

```bash
node --test tests/bridge-and-viewer.test.mjs
node scripts/doctor.mjs
```

---

## 开源协议

[MIT](LICENSE)
