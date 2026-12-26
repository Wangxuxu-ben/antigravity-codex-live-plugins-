<p align="center">
  <img src="assets/logo.svg" alt="Codex Live Logo" width="84" height="84" />
</p>

<h1 align="center">Antigravity Codex Live</h1>

<p align="center">
  <strong>The grad-student &amp; researcher dream duo: Gemini thinks, Codex builds — stop being a human copy-paste courier between two AIs, running 100% on your existing weekly subscriptions ($0 extra API cost).</strong>
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="#why-this-exists">Why Two Agents?</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#recommended-two-agent-workflow">Workflow Playbook</a> ·
  <a href="#workspace-configuration">Workspaces</a> ·
  <a href="#security--guardrails">Security</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.5-339933?logo=node.js&logoColor=white" alt="Node.js >= 22.5" />
  <img src="https://img.shields.io/badge/Runtime_Dependencies-0-2563EB" alt="Zero runtime dependencies" />
  <img src="https://img.shields.io/badge/Extra_API_Cost-%240_(Weekly_Quota)-10B981" alt="$0 Extra API Cost" />
  <img src="https://img.shields.io/badge/Platform-Windows_(Tested)_%7C_macOS_%26_Linux_(Untested)-64748B" alt="Platform support" />
  <img src="https://img.shields.io/badge/License-MIT-F59E0B" alt="MIT License" />
</p>

---

<p align="center">
  <img src="assets/preview-showcase.png" alt="Codex Live Side Pane — Dark (EN) & Light (ZH) Preview" width="920" />
</p>

> [!IMPORTANT]
> **Best Experience = Same Workspace:** Open the **same project folder** in both **Antigravity** and **Codex**. Both agents share files, git state, and `AGENTS.md`, and file-change links inside the **Codex Live** side pane open directly in Antigravity.  
> **Bring Your Own Workspaces:** Zero personal paths are hardcoded — workspaces are auto-discovered from Codex Desktop or configured via `workspaces.json` / `CODEX_BRIDGE_WORKSPACES`.

---

## Why This Exists

If you're a grad student, researcher, or developer juggling **Antigravity (Gemini)** and **OpenAI Codex (GPT)** every day, this probably sounds painfully familiar:

- **Stop being the human copy-paste courier between two AIs:** Brainstorm in Antigravity → copy-paste to Codex to code & run experiments → copy-paste walls of terminal logs back to Antigravity to debug → repeat 40 times a day. You shouldn't be the glue tool!
- **Gemini as the Brain, Codex as the Hands:** Antigravity shines at literature synthesis, architecture, experiment design, and clear human explanations; Codex is relentless at diving into repos, editing code, debugging builds, and running test suites.
- **Translate dense Codex "dragon-tongue" logs without losing raw truth:** Codex often outputs terse, ultra-dense engineering dumps that are exhausting to parse. Antigravity translates them into clear decisions and plain-English takeaways, while the **Codex Live** side pane streams **100% verbatim commentary, commands, exit codes, file diffs, and final replies** so nothing gets hidden.
- **Why only two agents (and not a complex multi-agent swarm)?** Heavy multi-agent frameworks demand daemons, queues, API keys, and terrifyingly broad permissions over your thesis or experiment repo. We intentionally stay focused on **two agents only** — zero bloat, strict workspace isolation, and full live visibility with a one-click **Stop** button.
- **$0 extra API bills thanks to `codex exec` weekly subscription support:** OpenAI's Codex CLI (`codex exec`) runs directly on your existing **ChatGPT subscription weekly quota** (5-hour & 7-day windows). Paired with your Antigravity subscription, the whole two-agent workflow runs **100% on your two existing weekly quotas — no API keys, no surprise token bills**.

### How It Compares

| Approach | Setup Complexity | Extra API Cost | Visibility | Workspace Safety |
| :--- | :---: | :---: | :---: | :---: |
| **Manual Copy-Paste** | Low | $0 | Manual | Manual |
| **Heavy Multi-Agent Swarms** | High (daemons / brokers / keys) | Pay-per-token API | Often opaque logs | Broad shell permissions |
| **Antigravity Codex Live (This Plugin)** | **1 plugin, 0 npm runtime deps** | **$0 (uses both weekly quotas)** | **Live native side pane + raw logs** | **Strict allowlist + read-only fallback** |

---

## Key Features

- **Single Self-Contained Antigravity Plugin:** Bundles the MCP bridge (`bridge/server.mjs`), the live MCP App side pane (`viewer/server.mjs` + pre-built `dist/app.html`), and clean collaboration rules (`rules/AGENTS.md`) — uses `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` with zero hardcoded paths.
- **Reply-First Live Side Pane (MCP App) + Direct Chat Composer:**
  - **Talk Directly to Codex Inside the Side Pane:** Built-in bottom composer (`Ctrl+Enter` / `Cmd+Enter`) with sandbox toggle (`Workspace write` / `Read-only`) and `+ New` channel creator (pick a registered workspace or read-only scratch). Works smoothly even if Antigravity's own model hits a quota cooldown, and every turn syncs to `bridge.db` so Antigravity can review it anytime.
  - Chronological process timeline interleaving **Codex commentary**, **grouped shell commands** (with exit codes & full stdout/stderr on click), **clickable file changes**, and **final Markdown replies**.
  - Live **PID health heartbeat**, **latest output snapshot**, and one-click **Stop** button for running jobs.
  - **Real-Time Telemetry Bar:** Queries Codex CLI's official `app-server` (`account/rateLimits/read`, zero tokens used, with local rollout fallback) to display live **5h remaining**, **7d weekly remaining**, and **active context window %** — plus one-click switching of Codex's default **model** and **reasoning effort** (`low` / `medium` / `high` / `xhigh`, writing cleanly to `~/.codex/config.toml`).
  - **One-Click Handoff Back to Antigravity:** `Copy raw`, `Attach to next`, or `Ask AGY to review` right from each turn card.
  - **Bilingual UI (EN / 中文) & Native Theme Sync:** Auto-adapts to Antigravity Light/Dark themes and host locale, with an instant `EN / 中文` switcher in the top bar.
- **Token-Efficient Lossless Reading:** Defaults to `detail_level="findings"` (full verbatim final reply + filtered caveats/warnings/failed commands), saving context tokens while never hiding bugs discovered by Codex.
- **Strict Workspace Isolation:** Distinguishes registered workspaces (`workspace-write` by default) from non-workspace sessions (`read-only` inside an isolated scratch directory) and refuses to mix them on the same channel.
- **Automatic Codex Desktop Visibility (Zero Extra Tokens):** New bridge channels automatically pre-register an official `source="vscode"` thread via `codex app-server` (`thread/start` + `thread/name/set`, named `AG · <channel> · <timestamp>`) before running `codex exec resume`, so conversations appear directly inside **Codex Desktop** too — with seamless fallback to headless `codex exec` on older CLIs. You can also bind existing Desktop threads via `codex_bind_session`.

---

## Architecture

```mermaid
flowchart LR
    User["You in Antigravity"] --> AGY["Antigravity Agent (Brain & Translator)"]
    AGY -->|"MCP stdio: codex_ask / codex_sessions"| Bridge["bridge/server.mjs (Zero-Dep Node)"]
    Bridge -->|"codex exec --json (Weekly Subscription Quota)"| Codex["Local OpenAI Codex CLI"]
    Bridge -->|"SQLite WAL + JSONL logs"| DB["${PLUGIN_DATA}/bridge.db & jobs/*.jsonl"]
    DB -->|"Read-only live polling"| Viewer["viewer/server.mjs (MCP App)"]
    CodexHome["~/.codex/ (config.toml, sessions, state_5.sqlite)"] -.->|"Read quota / models / workspaces"| Viewer
    CodexHome -.->|"Read workspaces / threads"| Bridge
    Viewer -->|"Isolated iframe (ui://codex-live/app.html)"| Pane["Codex Live Side Pane (Timeline · Quota · Stop · Review)"]
    Pane -->|"Attach context / Ask AGY to review"| AGY
```

---

## Quick Start

### Prerequisites

- **Google Antigravity** (App or IDE with plugin / MCP App support)
- **Node.js `>= 22.5.0`** (uses built-in `node:sqlite`, zero runtime `npm install` needed!)
- **OpenAI Codex CLI** (`@openai/codex` or Codex Desktop app) signed in with your ChatGPT account:
  ```bash
  npm install -g @openai/codex
  codex login
  ```

> [!NOTE]
> **Platform Verification Status:** This release has been **verified on Windows (Node.js v24.15.0)** with 11/11 automated tests and live Antigravity + Codex runs. Cross-platform support for **macOS and Linux** (`scripts/install.sh`, POSIX paths, shell unwrapping, and CLI discovery) is implemented and statically/unit-checked, but **has not yet been tested on live macOS or Linux machines** — feedback and PRs from macOS/Linux users are very welcome!

### Option 1: One-Command Install (Recommended)

Clone the repository and run the installer for your OS. It copies the plugin bundle into `~/.gemini/config/plugins/codex-live` and runs `doctor.mjs` automatically.

**Windows (PowerShell):**
```powershell
git clone https://github.com/Wangxuxu-ben/antigravity-codex-live-plugins-.git
cd antigravity-codex-live-plugins-
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

**macOS / Linux:**
```bash
git clone https://github.com/Wangxuxu-ben/antigravity-codex-live-plugins-.git
cd antigravity-codex-live-plugins-
bash ./scripts/install.sh
```

### Option 2: Manual Install

Copy this repository directly into your Antigravity plugins folder:
- **Windows:** `%USERPROFILE%\.gemini\config\plugins\codex-live`
- **macOS / Linux:** `~/.gemini/config/plugins/codex-live`

Then run the built-in health check:
```bash
node scripts/doctor.mjs
```

> [!TIP]
> After installing, enable **Codex Live** in Antigravity's **Plugins / Customizations** page (restart Antigravity once if the newly added folder hasn't appeared in the sidebar menu yet). Then open the side pane from the **`+` side pane menu** or left sidebar!

---

## How to Invoke Codex (Daily Workflow)

Once enabled, the bundled [rules/AGENTS.md](rules/AGENTS.md) automatically teaches Antigravity how to orchestrate local Codex via MCP — no manual CLI flags needed:

1. **Delegate in plain language from Antigravity's main chat (recommended):**
   - First time in a project: *"Check my registered Codex workspaces, then ask Codex to debug this test failure and run the suite."*
   - Follow-ups: *"Ask Codex to refactor this module at `high` reasoning effort and translate its findings clearly for me."*
2. **Chat directly in the Codex Live side pane:**
   - Click **`+`** in the top bar to start a channel (choose a registered workspace or read-only scratch), or pick an existing channel, type into the bottom composer, and press **`Ctrl+Enter`** (`Cmd+Enter` on macOS).
3. **Switch model & reasoning effort anytime:**
   - Click the model pill in the side pane header to update defaults in `~/.codex/config.toml` (takes effect on the next turn), or pass `model` / `reasoning_effort` per turn.

### Seeing & Resuming Bridge Sessions Inside Codex Desktop

> [!TIP]
> **Visible in Codex Desktop Automatically:** When starting a new channel, the bridge uses the official `codex app-server` (`thread/start` + `thread/name/set`, 0 extra tokens) to create a Desktop-visible thread (`AG · <channel> · <timestamp>`) and then runs `codex exec resume` on it. That means new bridge conversations show up directly in **Codex Desktop** under the same workspace! *(On older Codex CLIs without `app-server`, it gracefully falls back to headless `codex exec`.)*

> [!WARNING]
> **Avoid Concurrent Writes on the Same Thread:** You can inspect the thread in Codex Desktop anytime or continue chatting there after Antigravity's turn finishes, but **do not send a message in Codex Desktop to the exact same `AG · ...` thread while Antigravity is actively running a turn on it**, or both processes will contend for the same thread writer lock.

Other ways to connect or take over sessions:
- **Bind an existing Desktop thread:** Create a thread in Codex Desktop first, then ask Antigravity to bind your channel via `codex_bind_session`.
- **Native CLI resume:** Run `codex resume <codex_thread_id>` in your terminal to pick up any thread interactively.

---

## Recommended Two-Agent Workflow

A bridge alone isn't enough — without clear collaboration rules, two AIs quickly fall into an echo chamber or overwrite each other's files. We distilled our battle-tested research & engineering rules into a full playbook + drop-in project `AGENTS.md` template:

👉 **[Read the Two-Agent Collaboration Playbook (`docs/WORKFLOW.md`)](docs/WORKFLOW.md)**

Key practices included in the template:
- **Anti-Anchoring Blind Collision:** Before major architecture or research bets, Antigravity sends Codex the problem, classified constraints, and raw evidence **while hiding its own preferred design** — breaking the dual-AI echo chamber.
- **3-Tier Constraint Separation + Ceiling & Minimal Probe First:** Separate *essential* vs. *user-mandated* vs. *legacy-inherited* constraints and run the cheapest discriminating probe before committing heavy compute.
- **Anti-Sycophancy & Explicit Caveat Handling:** Strictly separate measured facts from estimates, refuse sunk-cost storytelling, and address every warning or failed command Codex finds (`detail_level="findings"`).
- **Single-Writer Safety & Immutable Experiment Receipts:** Never let two sessions edit the same file simultaneously; keep frozen baselines read-only and log decisive passes *and* failures in a concise `RESULT.md`.

---

## Workspace Configuration

To prevent accidental edits across projects, `codex_ask` requires declaring whether a new channel runs **inside a registered workspace** (`in_workspace: true`) or **outside all workspaces** (`in_workspace: false`, defaulting to `read-only`).

Workspaces are merged automatically from three sources — pick whichever fits your setup:

1. **Codex Desktop Auto-Discovery (Zero Config):** Any project folder registered in Codex Desktop (`~/.codex/state_5.sqlite`) is automatically recognized.
2. **`workspaces.json` (Great for CLI-Only Users):** Copy [`workspaces.example.json`](workspaces.example.json) to `workspaces.json` inside your plugin data directory (or plugin root):
   ```json
   {
     "workspaces": [
       { "name": "my-web-app", "path": "/Users/you/code/my-web-app" },
       { "name": "ml-lab", "path": "D:\\Projects\\ml-lab" }
     ]
   }
   ```
3. **Environment Variable:** Set `CODEX_BRIDGE_WORKSPACES` (OS path-delimiter separated paths, or a JSON array) or `CODEX_BRIDGE_WORKSPACES_FILE` in `mcp_config.json` -> `mcpServers.bridge.env`.

> [!NOTE]
> **Remember:** Open the **exact same workspace directory** in Antigravity and Codex so both agents operate on the same repo, obey the same project `AGENTS.md`, and let you click Codex's modified files right inside the side pane.

---

## Exposed MCP Tools

### Bridge Server (`codex-live_bridge`)

| Tool | Purpose |
| :--- | :--- |
| `codex_ask` | Dispatch a task to local `codex exec` (sync with auto-promote to async, or immediate async). Supports `thread`, `cwd`, `in_workspace`, `sandbox`, `model`, `reasoning_effort`. |
| `codex_job_status` | Poll an async job, list recent jobs, or cancel a running Codex process (`cancel: true`). |
| `codex_sessions` | List registered workspaces, active bridge channels, effective model/effort, and recent Codex Desktop sessions. |
| `codex_read_thread` | Read recent turns from a Codex rollout JSONL (`detail_level: "findings"` by default; `"full"` on demand). |
| `codex_bind_session` | Bind a bridge channel name to an existing Codex Desktop thread UUID so replies appear in Codex Desktop too. |

*(Optional: pass `--enable-mailbox` to `bridge/server.mjs` if you also want the legacy `mailbox_post` / `mailbox_read` / `mailbox_threads` tools.)*

### Viewer Server (`codex-live_viewer`)

| Tool | Visibility | Purpose |
| :--- | :---: | :--- |
| `open_codex_live` | Model + UI Entrypoint | Opens the **Codex Live** side pane (`aux_pane` + `global` sidebar). |
| `codex_live_state` | App-only | Read-only live snapshot polling for the side pane. |
| `codex_live_set_config` | App-only | Updates default `model` & `model_reasoning_effort` in `~/.codex/config.toml`. |
| `codex_live_cancel_job` | App-only | Safely stops a running job recorded in `bridge.db`. |
| `codex_live_send` | App-only | Dispatches a direct prompt to local `codex exec` / `resume` from the side pane composer (with workspace & concurrent-run guardrails). |

---

## Security & Guardrails

- **100% Local Execution:** No cloud relay, no telemetry server, no third-party proxy. Everything runs over local stdio JSON-RPC and local SQLite WAL.
- **No Shell Injection:** Spawns the local Codex binary directly (`shell: false`) with explicit argument arrays.
- **Hard Workspace Separation:** Refuses to mix `in_workspace=true` and `in_workspace=false` on the same channel, and defaults non-workspace sessions to `read-only` inside a dedicated scratch folder.
- **Scoped Process Cancellation:** The side pane's **Stop** button only terminates a PID explicitly recorded as `running` in `bridge.db`.
- **Minimal File Writes:** Only writes bridge state under `${PLUGIN_DATA}` and (when you click the model/effort selector) atomically updates `model` / `model_reasoning_effort` in `~/.codex/config.toml`.

---

## Limitations & Roadmap

We keep the scope intentionally honest and focused:

- **Two Agents Only (By Design):** Currently bridges **Antigravity ↔ OpenAI Codex CLI** only. If you need an arbitrary N-agent swarm across 5+ providers, this is not that tool — it is built for rock-solid, low-friction 2-agent daily work.
- **Weekly Subscription Limits Still Apply:** Using `codex exec` consumes your local ChatGPT subscription's 5h and 7d quotas (visible live in the side pane). Heavy background loops will naturally count toward those quotas.
- **Windows Verified; macOS & Linux Untested on Live Hardware:** Core functionality, installer (`scripts/install.ps1`), and 11/11 tests are verified on Windows. `scripts/install.sh` and POSIX path/CLI handling have not yet been live-tested on real macOS/Linux machines.
- **Node.js `>= 22.5.0` Required:** Uses Node's built-in `node:sqlite` module to stay at zero runtime dependencies.
- **Codex CLI Headless Approval Mode:** Dispatched tasks run with `approval_policy="never"` inside the chosen sandbox (`workspace-write` or `read-only`) so headless `codex exec` doesn't block forever on interactive prompts. Keep your workspace allowlist tight and review diffs in git.

---

## Development & Testing

Rebuilding the single-file side pane HTML bundle (only needed if you edit `viewer/ui-src/`):

```bash
cd viewer/ui-src
npm install
npm run build
```

Running the built-in test suite & environment doctor:

```bash
node --test tests/bridge-and-viewer.test.mjs
node scripts/doctor.mjs
```

---

## License

[MIT](LICENSE)
