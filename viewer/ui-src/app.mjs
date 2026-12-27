import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import katex from "katex";
import { Marked } from "marked";

const app = new App({ name: "Codex Live", version: "1.0.0" }, {});
const marked = new Marked({ gfm: true, breaks: true });

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

marked.use({
  renderer: {
    html(token) {
      return escapeHtml(token.text || "");
    },
    table(token) {
      const header = this.parser.parseInline
        ? `<tr>${token.header
            .map((cell) => `<th>${this.parser.parseInline(cell.tokens)}</th>`)
            .join("")}</tr>`
        : "";
      const rows = token.rows
        .map(
          (row) =>
            `<tr>${row
              .map((cell) => `<td>${this.parser.parseInline(cell.tokens)}</td>`)
              .join("")}</tr>`
        )
        .join("");
      return `<div class="table-wrap"><table><thead>${header}</thead><tbody>${rows}</tbody></table></div>`;
    },
    link(token) {
      const href = token.href || "";
      const text = this.parser.parseInline(token.tokens);
      const safeHref = escapeHtml(href);
      return `<a href="${safeHref}" data-href="${safeHref}">${text}</a>`;
    },
  },
});

function renderKatexExpr(expr, displayMode) {
  try {
    const html = katex.renderToString(String(expr || "").trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
    });
    return displayMode ? `<div class="katex-display-wrap">${html}</div>` : html;
  } catch {
    return `<code>${escapeHtml(expr)}</code>`;
  }
}

function renderMarkdown(mdText) {
  if (!mdText) return "";
  try {
    const codeTokens = [];
    const mathTokens = [];
    const pushCode = (m) => {
      const idx = codeTokens.length;
      codeTokens.push(m);
      return `CODEXLIVECODE${idx}TOKEN`;
    };
    const pushMath = (expr, displayMode) => {
      const idx = mathTokens.length;
      mathTokens.push(renderKatexExpr(expr, displayMode));
      return displayMode
        ? `\n\nCODEXLIVEMATH${idx}TOKEN\n\n`
        : `CODEXLIVEMATH${idx}TOKEN`;
    };

    // 1. Shield fenced code blocks & inline code spans before math extraction
    let src = String(mdText)
      .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, pushCode)
      .replace(/`[^`\n]+`/g, pushCode);

    // 2. Extract LaTeX display math: $$...$$ and \[...\]
    src = src.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr) => pushMath(expr, true));
    src = src.replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr) => pushMath(expr, true));

    // 3. Extract LaTeX inline math: \(...\) and guarded $...$
    src = src.replace(/\\\(([\s\S]+?)\\\)/g, (_m, expr) => pushMath(expr, false));
    src = src.replace(/(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/g, (full, pre, expr) => {
      // Avoid accidental currency pairs like "$5 to $10" when expr is plain prose/numbers
      if (/^\d+(?:[.,]\d+)?\s+[a-zA-Z\u4e00-\u9fa5]/.test(expr)) return full;
      return `${pre}${pushMath(expr, false)}`;
    });

    // 4. Restore code tokens so marked renders code blocks normally
    src = src.replace(/CODEXLIVECODE(\d+)TOKEN/g, (_m, i) => codeTokens[Number(i)] ?? "");

    // 5. Parse Markdown and restore rendered KaTeX HTML
    let html = marked.parse(src);
    html = html.replace(/<p>\s*CODEXLIVEMATH(\d+)TOKEN\s*<\/p>/g, (_m, i) => mathTokens[Number(i)] ?? "");
    html = html.replace(/CODEXLIVEMATH(\d+)TOKEN/g, (_m, i) => mathTokens[Number(i)] ?? "");
    return html;
  } catch {
    return `<pre>${escapeHtml(mdText)}</pre>`;
  }
}

// Bilingual UI strings (English & Simplified Chinese)
const I18N = {
  en: {
    langTag: "中文",
    langTip: "Switch UI to Chinese",
    modeAll: "All",
    modeLatest: "Latest",
    noChannels: "No channels",
    channelsTitle: "Bridge Channels",
    noChannelRecords: "No bridge channels yet",
    turnsUnit: (n) => `${n} ${n === 1 ? "turn" : "turns"}`,
    currentTag: "active",
    readOnlyWs: "read-only scratch",
    defaultModelTitle: "Default Model",
    availableUnit: (n) => `${n} available`,
    effortTitle: "Reasoning Effort",
    writesConfig: "Writes ~/.codex/config.toml",
    nextTurnEffect: "Applies next turn",
    savedToast: (m, e) => `Set to ${m} · ${e} (applies next turn)`,
    saveFailed: (e) => `Save failed: ${e}`,
    q5hLabel: "5h",
    q7dLabel: "7d",
    qCtxLabel: "CTX",
    q5hTip: (used, rem, reset, sampled, resetElapsed, isLive) =>
      resetElapsed
        ? `5-hour window has reset (100% available; previous sample ${sampled || "earlier"})`
        : `5-hour window: ${used}% used, ${rem}% remaining${reset ? ` (resets ${reset})` : ""}${sampled ? ` · ${isLive ? "Live" : "Log"} ${sampled}` : ""}`,
    q7dTip: (used, rem, reset, sampled, resetElapsed, isLive) =>
      resetElapsed
        ? `7-day weekly quota has reset (100% available; previous sample ${sampled || "earlier"})`
        : `7-day weekly quota: ${used}% used, ${rem}% remaining${reset ? ` (resets ${reset})` : ""}${sampled ? ` · ${isLive ? "Live" : "Log"} ${sampled}` : ""}`,
    qCtxTip: (u, w, pct) =>
      `Active Codex context window: ${u} / ${w} tokens (${pct}%)`,
    dbMissing: "Bridge DB not initialized yet",
    noQuotaYet: "Waiting for quota sample",
    status: {
      running: "Running",
      completed: "Done",
      failed: "Failed",
      cancelled: "Stopped",
      interrupted: "Interrupted",
      unknown: "Unknown",
    },
    justNow: "just now",
    secAgo: (s) => `${s}s ago`,
    minAgo: (m) => `${m}m ago`,
    hrMinAgo: (h, m) => (m > 0 ? `${h}h ${m}m ago` : `${h}h ago`),
    deadTag: " · ⚠ Process exited",
    runningBanner: (elapsed, deadTag, age, detail) =>
      `Running ${elapsed}${deadTag}${age ? ` · last active ${age}` : ""} · ${detail}`,
    workingFallback: "Executing task…",
    monitorWait: (mins) =>
      mins > 0 ? `Waiting in background monitor (~${mins}m poll window)` : "Polling background monitor",
    runningTool: (name) => `Running tool ${name}`,
    emptyTitle: "Ready for Codex Tasks",
    emptyDesc:
      "Dispatch engineering tasks from Antigravity via codex_ask. Live commentary, commands, file diffs, errors, and subscription quotas stream here automatically.",
    emptyTip:
      "Tip: Open the same workspace folder in both Antigravity and Codex for shared files, AGENTS.md alignment, and clickable file links.",
    setupWsOk: (n) => `${n} workspace${n === 1 ? "" : "s"} registered`,
    setupWsNone: "No workspace registered yet",
    setupCfgOk: "Codex config detected",
    setupCfgNone: "~/.codex/config.toml not found",
    starterBtn: "Check Codex workspaces",
    starterPrompt: "Check my registered Codex workspaces and recent sessions with codex_sessions.",
    turnNum: (n) => `Turn ${n}`,
    cacheChip: (pct) => `Cache ${pct}%`,
    cacheTip: (inTok, cached, outTok) =>
      `Input ${inTok} / Cached ${cached} / Output ${outTok}`,
    foldTip: (collapsed) => (collapsed ? "Click to expand turn" : "Click to collapse turn"),
    pidDead: (pid) => `PID ${pid || "?"} exited · possible interruption`,
    pidAlive: (pid) => (pid ? `PID ${pid} running` : "Running"),
    lastActive: (t, age) => `Last activity ${t}${age ? ` (${age})` : ""}`,
    stopBtn: "Stop",
    stoppingBtn: "Stopping…",
    stoppedToast: "Stop signal sent to Codex job",
    stopFailed: (e) => `Stop failed: ${e}`,
    curStatus: "Status: ",
    curCmd: "Running: ",
    latestSnapshot: "Latest Output Snapshot",
    promptLabel: "Prompt",
    processHeader: (n) => `Process (${n})`,
    cmdPill: (n) => `${n} cmds`,
    failPill: (n) => `${n} failed`,
    filePill: (n) => `${n} files`,
    expandFailed: "Show failed",
    collapseSteps: "Hide steps",
    expandSteps: "Show steps",
    onlyRecent3: "Last 3 only",
    showAllUpdates: (n) => `Show all ${n}`,
    codexBooting: "Codex started — reading workspace and executing…",
    foldedEarlier: (n) => `Collapsed ${n} earlier updates and steps`,
    expandAll: "Expand all",
    latestUpdate: "Live",
    stepSummary: (cmd, files, run, fail) => {
      const p = [];
      if (cmd > 0) p.push(`${cmd} ${cmd === 1 ? "cmd" : "cmds"}`);
      if (files > 0) p.push(`${files} ${files === 1 ? "file" : "files"}`);
      if (run > 0) p.push(`${run} running`);
      if (fail > 0) p.push(`${fail} failed`);
      return p.join(" · ") || "Steps";
    },
    cmdRunning: "running",
    emptyCmd: "(empty command)",
    fullCommand: "Command",
    cmdOutput: "Output",
    copy: "Copy",
    copyOutput: "Copy output",
    copiedCmd: "Command copied",
    copiedOut: "Output copied",
    copyFailed: "Copy failed",
    noOutputRunning: "Command running, no stdout yet…",
    noOutputDone: "(no stdout)",
    fileChangesTitle: (n) => `File changes (${n})`,
    fcKind: { add: "Add", delete: "Del", update: "Mod" },
    finalReplyTitle: "Codex Final Reply",
    warningsToggle: (n) => `${n} environment/config warning${n === 1 ? "" : "s"}`,
    copyRaw: "Copy raw",
    copiedRaw: "Copied Codex output",
    attachNext: "Attach to next",
    attachedToast: "Attached to chat composer",
    attachFailed: "Attach failed",
    askReview: "Ask AGY to review",
    reviewSent: "Sent review request to Antigravity",
    sendFailed: "Failed to send message",
    reviewPrompt: (thread, jobId) =>
      `Please independently verify Codex's latest reply and raw evidence on channel '${thread}' (job ${jobId}), and translate key findings clearly.`,
    cannotOpenFile: "Cannot open this file in the current view",
    hostNoFileOpen: "Host does not support opening files in side pane",
    cannotOpenLink: "Could not open external link",
    autoOn: "Live auto-poll enabled",
    autoOff: "Live auto-poll paused",
    refreshed: "Refreshed",
    initFailed: (e) => `Initialization failed: ${e}`,
    composerPlaceholder: "Message Codex directly…",
    composerRunningPlaceholder: "Codex is running on this channel…",
    sandboxWrite: "Workspace write",
    sandboxRead: "Read-only",
    sandboxLockedTip: "Non-workspace scratch channels stay read-only for safety",
    sandboxToggleTip: "Click to toggle workspace-write / read-only",
    sendBtn: "Send",
    sendingBtn: "Sending…",
    runningBtn: "Running",
    sentToast: (th) => `Sent to Codex on '${th}'`,
    sendErrToast: (e) => `Send failed: ${e}`,
    newChannelTitle: "New Codex Channel",
    newChannelName: "Channel Name",
    newChannelScope: "Workspace",
    newChannelScratch: "Read-only Scratch (outside workspaces)",
    newChannelCreate: "Create",
    newChannelCancel: "Cancel",
    newChannelReady: (name) => `Channel '${name}' ready — type below to start`,
    newChannelTooltip: "New Codex channel",
  },
  zh: {
    langTag: "EN",
    langTip: "切换为英文界面",
    modeAll: "全部",
    modeLatest: "最新",
    noChannels: "暂无频道",
    channelsTitle: "桥接频道",
    noChannelRecords: "暂无频道记录",
    turnsUnit: (n) => `${n} 轮`,
    currentTag: "当前",
    readOnlyWs: "只读隔离区",
    defaultModelTitle: "默认模型",
    availableUnit: (n) => `${n} 可用`,
    effortTitle: "思考程度",
    writesConfig: "写入 ~/.codex/config.toml",
    nextTurnEffect: "下轮派发生效",
    savedToast: (m, e) => `已设为 ${m} · ${e}（下轮生效）`,
    saveFailed: (e) => `保存失败: ${e}`,
    q5hLabel: "5h",
    q7dLabel: "7d",
    qCtxLabel: "CTX",
    q5hTip: (used, rem, reset, sampled, resetElapsed, isLive) =>
      resetElapsed
        ? `5 小时窗口已重置（预计剩余 100%；上次采样 ${sampled || "较早"}）`
        : `5 小时窗口额度：已用 ${used}%，剩余 ${rem}%${reset ? `（${reset} 重置）` : ""}${sampled ? ` · ${isLive ? "实时查询" : "本地日志"} ${sampled}` : ""}`,
    q7dTip: (used, rem, reset, sampled, resetElapsed, isLive) =>
      resetElapsed
        ? `7 天周额度已重置（预计剩余 100%；上次采样 ${sampled || "较早"}）`
        : `7 天周额度：已用 ${used}%，剩余 ${rem}%${reset ? `（${reset} 重置）` : ""}${sampled ? ` · ${isLive ? "实时查询" : "本地日志"} ${sampled}` : ""}`,
    qCtxTip: (u, w, pct) =>
      `当前 Codex 会话上下文占用：${u} / ${w} tokens（${pct}%）`,
    dbMissing: "桥接数据库尚未初始化",
    noQuotaYet: "暂无额度采样",
    status: {
      running: "运行中",
      completed: "已完成",
      failed: "失败",
      cancelled: "已中止",
      interrupted: "已中断",
      unknown: "未知",
    },
    justNow: "刚刚",
    secAgo: (s) => `${s}s 前`,
    minAgo: (m) => `${m}m 前`,
    hrMinAgo: (h, m) => (m > 0 ? `${h}h ${m}m 前` : `${h}h 前`),
    deadTag: " · ⚠ 进程已退出",
    runningBanner: (elapsed, deadTag, age, detail) =>
      `运行中 ${elapsed}${deadTag}${age ? ` · 上次活动 ${age}` : ""} · ${detail}`,
    workingFallback: "正在执行任务…",
    monitorWait: (mins) =>
      mins > 0 ? `后台监控等待中（单次轮询约 ${mins} 分钟）` : "后台监控轮询中",
    runningTool: (name) => `执行工具 ${name}`,
    emptyTitle: "等待 Codex 任务",
    emptyDesc:
      "在 Antigravity 中通过 codex_ask 派发任务后，Codex 的过程汇报、执行命令、文件改动、报错与实时订阅额度会同步显示在这里。",
    emptyTip:
      "最佳实践：在 Antigravity 和 Codex 中打开同一个工作区目录，共享文件与 AGENTS.md，且侧边栏文件链接可直接点击跳转。",
    setupWsOk: (n) => `已识别 ${n} 个工作区`,
    setupWsNone: "尚未配置工作区",
    setupCfgOk: "已检测到 Codex 配置",
    setupCfgNone: "未找到 ~/.codex/config.toml",
    starterBtn: "检查 Codex 工作区",
    starterPrompt: "请调用 codex_sessions 检查我本机已注册的 Codex 工作区和最近会话。",
    turnNum: (n) => `第 ${n} 轮`,
    cacheChip: (pct) => `缓存 ${pct}%`,
    cacheTip: (inTok, cached, outTok) =>
      `输入 ${inTok} / 缓存命中 ${cached} / 输出 ${outTok}`,
    foldTip: (collapsed) => (collapsed ? "点击展开本轮详情" : "点击折叠本轮"),
    pidDead: (pid) => `PID ${pid || "?"} 已退出 · 疑似异常中断`,
    pidAlive: (pid) => (pid ? `PID ${pid} 运行中` : "运行中"),
    lastActive: (t, age) => `上次活动 ${t}${age ? `（${age}）` : ""}`,
    stopBtn: "中止",
    stoppingBtn: "中止中…",
    stoppedToast: "已向 Codex 任务发送中止信号",
    stopFailed: (e) => `中止失败: ${e}`,
    curStatus: "当前状态：",
    curCmd: "当前命令：",
    latestSnapshot: "最近输出快照",
    promptLabel: "指令",
    processHeader: (n) => `过程汇报 (${n})`,
    cmdPill: (n) => `${n} 命令`,
    failPill: (n) => `${n} 失败`,
    filePill: (n) => `改 ${n} 文件`,
    expandFailed: "展开失败步骤",
    collapseSteps: "收起步骤",
    expandSteps: "展开步骤",
    onlyRecent3: "仅看近 3 条",
    showAllUpdates: (n) => `展开全部 ${n} 条`,
    codexBooting: "Codex 已启动，正在读取现场并执行…",
    foldedEarlier: (n) => `已折叠较早的 ${n} 条过程汇报与中间步骤`,
    expandAll: "展开全部",
    latestUpdate: "最新汇报",
    stepSummary: (cmd, files, run, fail) => {
      const p = [];
      if (cmd > 0) p.push(`${cmd} 条命令`);
      if (files > 0) p.push(`改 ${files} 个文件`);
      if (run > 0) p.push(`${run} 条运行中`);
      if (fail > 0) p.push(`${fail} 条失败`);
      return p.join(" · ") || "执行步骤";
    },
    cmdRunning: "运行中",
    emptyCmd: "(空命令)",
    fullCommand: "完整命令",
    cmdOutput: "命令输出",
    copy: "复制",
    copyOutput: "复制输出",
    copiedCmd: "已复制命令",
    copiedOut: "已复制输出",
    copyFailed: "复制失败",
    noOutputRunning: "命令正在执行，尚无标准输出…",
    noOutputDone: "（无标准输出）",
    fileChangesTitle: (n) => `文件改动 (${n})`,
    fcKind: { add: "新增", delete: "删除", update: "修改" },
    finalReplyTitle: "Codex 最终回复",
    warningsToggle: (n) => `${n} 条环境/配置提示`,
    copyRaw: "复制原话",
    copiedRaw: "已复制 Codex 原话",
    attachNext: "附到下条",
    attachedToast: "已附到主对话输入框",
    attachFailed: "附加失败",
    askReview: "AGY 复核",
    reviewSent: "已发送复核请求到主对话",
    sendFailed: "发送失败",
    reviewPrompt: (thread, jobId) =>
      `请独立复核 Codex 在频道 ${thread}（任务 ${jobId}）刚给出的最新回复与原件证据，并用清晰人话总结关键结论。`,
    cannotOpenFile: "当前视图无法直接打开该文件",
    hostNoFileOpen: "当前宿主不支持侧栏打开文件",
    cannotOpenLink: "无法打开外部链接",
    autoOn: "已开启实时自动轮询",
    autoOff: "已暂停自动轮询",
    refreshed: "已刷新",
    initFailed: (e) => `初始化失败: ${e}`,
    composerPlaceholder: "直接发消息给 Codex…",
    composerRunningPlaceholder: "当前频道运行中，等待完成或点击中止…",
    sandboxWrite: "工作区可写",
    sandboxRead: "只读",
    sandboxLockedTip: "非工作区隔离频道默认锁定只读以防误改文件",
    sandboxToggleTip: "点击切换工作区可写 / 只读沙箱",
    sendBtn: "发送",
    sendingBtn: "发送中…",
    runningBtn: "运行中",
    sentToast: (th) => `已发送到频道 ${th}`,
    sendErrToast: (e) => `发送失败: ${e}`,
    newChannelTitle: "新建 Codex 频道",
    newChannelName: "频道名称",
    newChannelScope: "所属工作区",
    newChannelScratch: "只读隔离区（工作区外）",
    newChannelCreate: "创建",
    newChannelCancel: "取消",
    newChannelReady: (name) => `已切换到新频道 ${name}，在下方输入即可对话`,
    newChannelTooltip: "新建 Codex 频道",
  },
};

function detectDefaultLang(localeStr = "") {
  const s = String(localeStr || navigator.language || "en").toLowerCase();
  return s.startsWith("zh") ? "zh" : "en";
}

// Consistent 1.5px-stroke inline SVGs
const SVG_CHEVRON_R = `<svg class="ico ico-sm" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 4.5 9.5 8 6 11.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const SVG_CHEVRON_D = `<svg class="ico ico-sm" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 6 8 9.5 11.5 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const SVG_CHECK = `<svg class="ico ico-sm" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const SVG_COPY = `<svg class="ico ico-sm" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" stroke="currentColor" stroke-width="1.4"/></svg>`;
const SVG_PAPERCLIP = `<svg class="ico ico-sm" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10.8 4.8 6.2 9.4a1.4 1.4 0 0 0 2 2l5-5a2.6 2.6 0 1 0-3.7-3.7l-5.2 5.2a3.8 3.8 0 0 0 5.4 5.4l4.1-4.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const SVG_CHECK_CIRCLE = `<svg class="ico ico-sm" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.8" stroke="currentColor" stroke-width="1.4"/><path d="M5.6 8.2 7.3 9.9 10.6 6.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const SVG_TERM = `<svg class="ico ico-sm" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 4.5 6.5 8 3 11.5M8 11.5h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const SVG_FILE = `<svg class="ico ico-sm" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 2.5h4.8l3.2 3.2v7.8a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M9 2.5V6h3.5" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
const SVG_WARN = `<svg class="ico ico-sm" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.4 14 13H2L8 2.4Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6.3v3.1M8 11.2h.01" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
const SVG_STOP = `<svg class="ico ico-sm" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/></svg>`;

const state = {
  lang: detectDefaultLang(),
  langManual: false,
  snapshot: null,
  selectedThread: "",
  viewMode: "all", // 'all' | 'latest'
  autoPoll: true,
  polling: false,
  savingConfig: false,
  sendingPrompt: false,
  cancellingJobId: "",
  sandboxOverride: "", // '' | 'workspace-write' | 'read-only'
  draftChannel: null, // { name, in_workspace, cwd, workspace_name, sandbox }
  newModalScope: "", // '__scratch__' | root_path
  openPopover: null, // 'thread' | 'new' | 'config' | null
  collapsedCards: new Map(),
  expandedPrompts: new Set(),
  expandedCommentaries: new Set(),
  expandedGroups: new Set(),
  expandedCmdItems: new Set(),
  collapsedCmdItems: new Set(),
  expandedWarnings: new Set(),
  hostCaps: {},
  lastSignature: "",
  mockMode: false,
};

function t() {
  return I18N[state.lang] || I18N.en;
}

let pollTimer = null;
let toastTimer = null;

// DOM refs
const elDot = document.getElementById("brand-dot");
const elThreadTrigger = document.getElementById("thread-trigger");
const elThreadLabel = document.getElementById("thread-label");
const elNewThreadBtn = document.getElementById("btn-new-thread");
const elConfigTrigger = document.getElementById("config-trigger");
const elConfigModelText = document.getElementById("config-model-text");
const elConfigEffortText = document.getElementById("config-effort-text");
const elLangBtn = document.getElementById("btn-lang");
const elAutoBtn = document.getElementById("btn-auto");
const elRefreshBtn = document.getElementById("btn-refresh");
const elQuotaStrip = document.getElementById("quota-strip");
const elModeAll = document.getElementById("mode-all");
const elModeLatest = document.getElementById("mode-latest");
const elLiveBanner = document.getElementById("live-banner");
const elLiveBannerText = document.getElementById("live-banner-text");
const elFeed = document.getElementById("feed");
const elComposerInput = document.getElementById("composer-input");
const elComposerSandbox = document.getElementById("composer-sandbox");
const elComposerTarget = document.getElementById("composer-target");
const elComposerSend = document.getElementById("composer-send");
const elComposerSendLabel = document.getElementById("composer-send-label");
const elThreadPopover = document.getElementById("thread-popover");
const elNewThreadPopover = document.getElementById("new-thread-popover");
const elConfigPopover = document.getElementById("config-popover");
const elToast = document.getElementById("toast");

function showToast(msg) {
  elToast.textContent = msg;
  elToast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elToast.classList.remove("show"), 2200);
}

function fmtTime(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return iso;
  }
}

function fmtDuration(startIso, endIso) {
  if (!startIso) return "";
  const t0 = Date.parse(startIso);
  const t1 = endIso ? Date.parse(endIso) : Date.now();
  if (Number.isNaN(t0) || Number.isNaN(t1) || t1 < t0) return "";
  const sec = Math.floor((t1 - t0) / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

function fmtRelativeAge(iso) {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const L = t();
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 15) return L.justNow;
  if (diffSec < 60) return L.secAgo(diffSec);
  const m = Math.floor(diffSec / 60);
  if (m < 60) return L.minAgo(m);
  const h = Math.floor(m / 60);
  return L.hrMinAgo(h, m % 60);
}

function fmtResetTime(unixSec) {
  if (!unixSec) return "";
  try {
    const d = new Date(unixSec * 1000);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
    return `${d.getMonth() + 1}/${d.getDate()} ${d.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })}`;
  } catch {
    return "";
  }
}

function fmtTokens(n) {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(v >= 100_000 ? 0 : 1)}k`;
  return String(v);
}

function statusLabel(status) {
  const L = t();
  return L.status[status] || status || L.status.unknown;
}

function localizeRolloutAction(job) {
  const L = t();
  const info = job.rollout_action_info;
  if (info?.kind === "monitor_wait") return L.monitorWait(Number(info.minutes || 0));
  if (info?.kind === "tool" && info.name) return L.runningTool(info.name);
  return job.rollout_action || "";
}

function normalizeFileUri(href, cwd) {
  if (!href) return null;
  if (href.startsWith("http://") || href.startsWith("https://")) return { type: "web", uri: href };
  if (href.startsWith("file://")) return { type: "file", uri: href };
  if (/^[a-zA-Z]:[\\/]/.test(href)) {
    return { type: "file", uri: `file:///${href.replace(/\\/g, "/")}` };
  }
  if (href.startsWith("/")) {
    return { type: "file", uri: `file://${href}` };
  }
  if (cwd && !href.startsWith("#") && !href.includes("://")) {
    const normCwd = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
    const rel = href.replace(/\\/g, "/").replace(/^\.\//, "");
    const prefix = normCwd.startsWith("/") ? "file://" : "file:///";
    return { type: "file", uri: `${prefix}${normCwd}/${rel}` };
  }
  return null;
}

async function openHref(href, cwd) {
  const L = t();
  const target = normalizeFileUri(href, cwd);
  if (!target) return;
  if (target.type === "file") {
    try {
      const res = await app.request({
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri: target.uri },
      });
      if (res?.isError) showToast(L.cannotOpenFile);
      return;
    } catch {
      showToast(L.hostNoFileOpen);
      return;
    }
  }
  if (target.type === "web") {
    try {
      await app.openLink({ url: target.uri });
    } catch {
      showToast(L.cannotOpenLink);
    }
  }
}

// Popover Management
function closePopovers() {
  state.openPopover = null;
  elThreadPopover.hidden = true;
  elNewThreadPopover.hidden = true;
  elConfigPopover.hidden = true;
  elThreadTrigger.setAttribute("aria-expanded", "false");
  elNewThreadBtn.setAttribute("aria-expanded", "false");
  elConfigTrigger.setAttribute("aria-expanded", "false");
}

function positionPopover(popoverEl, triggerEl, alignRight = false) {
  const rect = triggerEl.getBoundingClientRect();
  const margin = 8;
  popoverEl.style.top = `${Math.round(rect.bottom + 6)}px`;
  if (alignRight) {
    const rightPx = Math.max(margin, Math.round(window.innerWidth - rect.right));
    popoverEl.style.left = "auto";
    popoverEl.style.right = `${rightPx}px`;
  } else {
    const leftPx = Math.max(margin, Math.round(rect.left));
    popoverEl.style.right = "auto";
    popoverEl.style.left = `${leftPx}px`;
  }
}

function renderThreadPopover() {
  const L = t();
  const threads = state.snapshot?.threads || [];
  const active = state.selectedThread || state.snapshot?.selected_thread || "";
  elThreadPopover.innerHTML = `<div class="pop-section-title"><span>${escapeHtml(
    L.channelsTitle
  )}</span><span>${threads.length}</span></div>`;
  const list = document.createElement("div");
  list.className = "pop-list";

  if (threads.length === 0) {
    list.innerHTML = `<div style="padding:10px 8px;color:var(--fg-dim);font-size:12px;">${escapeHtml(
      L.noChannelRecords
    )}</div>`;
  } else {
    for (const th of threads) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `pop-item${th.name === active ? " selected" : ""}`;
      const runDot =
        th.running_count > 0
          ? `<span class="live-pulse" style="display:inline-block;margin-right:5px;"></span>`
          : "";
      const wsLabel = th.workspace_name || (th.in_workspace === false ? L.readOnlyWs : "");
      btn.innerHTML = `
        <span class="pop-item-main">
          <span class="pop-item-title">${runDot}${escapeHtml(th.name)}</span>
          ${wsLabel ? `<span class="pop-item-ws">${escapeHtml(wsLabel)}</span>` : ""}
        </span>
        <span class="pop-item-sub">${escapeHtml(L.turnsUnit(th.job_count))}${
        th.name === active ? ` · ${escapeHtml(L.currentTag)}` : ""
      }</span>
      `;
      btn.addEventListener("click", () => {
        state.draftChannel = null;
        state.sandboxOverride = "";
        state.selectedThread = th.name;
        state.lastSignature = "";
        closePopovers();
        pollState(true);
      });
      list.appendChild(btn);
    }
  }
  elThreadPopover.appendChild(list);
}

function renderConfigPopover() {
  const L = t();
  const cfg = state.snapshot?.codex_config || { model: "", reasoning_effort: "medium", models: [] };
  const models = cfg.models || [];
  const activeModel = cfg.model || models[0]?.slug || "";
  const activeEffort = cfg.reasoning_effort || "medium";
  const curModelObj = models.find((m) => m.slug === activeModel);
  const efforts = curModelObj?.efforts?.length
    ? curModelObj.efforts
    : ["low", "medium", "high", "xhigh"];

  elConfigPopover.innerHTML = "";

  const mTitle = document.createElement("div");
  mTitle.className = "pop-section-title";
  mTitle.innerHTML = `<span>${escapeHtml(L.defaultModelTitle)}</span><span>${escapeHtml(
    L.availableUnit(models.length)
  )}</span>`;
  elConfigPopover.appendChild(mTitle);

  const mList = document.createElement("div");
  mList.className = "pop-list";
  for (const m of models) {
    const isSel = m.slug === activeModel;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `pop-item${isSel ? " selected" : ""}`;
    btn.disabled = state.savingConfig;
    btn.innerHTML = `
      <span>${escapeHtml(m.display_name || m.slug)}</span>
      ${isSel ? SVG_CHECK : `<span class="pop-item-sub">${escapeHtml(m.slug)}</span>`}
    `;
    btn.addEventListener("click", () => {
      let nextEffort = activeEffort;
      if (m.efforts?.length && !m.efforts.includes(nextEffort)) {
        nextEffort = m.default_effort || m.efforts[0];
      }
      saveCodexConfig(m.slug, nextEffort);
    });
    mList.appendChild(btn);
  }
  elConfigPopover.appendChild(mList);

  const div = document.createElement("div");
  div.className = "pop-divider";
  elConfigPopover.appendChild(div);

  const eTitle = document.createElement("div");
  eTitle.className = "pop-section-title";
  eTitle.innerHTML = `<span>${escapeHtml(L.effortTitle)}</span><span>${escapeHtml(activeEffort)}</span>`;
  elConfigPopover.appendChild(eTitle);

  const eGrid = document.createElement("div");
  eGrid.className = "effort-grid";
  const effortList = efforts.includes(activeEffort) ? efforts : [...efforts, activeEffort];
  for (const ef of effortList) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = `effort-chip${ef === activeEffort ? " selected" : ""}`;
    chip.disabled = state.savingConfig;
    chip.textContent = ef;
    chip.addEventListener("click", () => {
      const targetModel = activeModel || models[0]?.slug || null;
      saveCodexConfig(targetModel, ef);
    });
    eGrid.appendChild(chip);
  }
  elConfigPopover.appendChild(eGrid);

  const footer = document.createElement("div");
  footer.className = "pop-footer";
  footer.innerHTML = `<span>${escapeHtml(L.writesConfig)}</span><span>${escapeHtml(
    L.nextTurnEffect
  )}</span>`;
  elConfigPopover.appendChild(footer);
}

function defaultNewChannelName() {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `chat-${hh}${mm}`;
}

function renderNewThreadPopover() {
  const L = t();
  const workspaces = state.snapshot?.setup_info?.workspaces || [];
  if (!state.newModalScope) {
    state.newModalScope = workspaces.length > 0 ? workspaces[0].root_path : "__scratch__";
  }

  elNewThreadPopover.innerHTML = "";

  const head = document.createElement("div");
  head.className = "pop-section-title";
  head.innerHTML = `<span>${escapeHtml(L.newChannelTitle)}</span>`;
  elNewThreadPopover.appendChild(head);

  const nameLbl = document.createElement("label");
  nameLbl.className = "new-field-label";
  nameLbl.textContent = L.newChannelName;
  elNewThreadPopover.appendChild(nameLbl);

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.className = "new-input";
  nameInput.value = state.draftChannel?.name || defaultNewChannelName();
  nameInput.maxLength = 48;
  elNewThreadPopover.appendChild(nameInput);

  const wsLbl = document.createElement("div");
  wsLbl.className = "new-field-label";
  wsLbl.textContent = L.newChannelScope;
  elNewThreadPopover.appendChild(wsLbl);

  const wsList = document.createElement("div");
  wsList.className = "new-ws-list";

  const addOption = (key, title, subtitle) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `pop-item${state.newModalScope === key ? " selected" : ""}`;
    btn.innerHTML = `
      <span class="pop-item-main">
        <span class="pop-item-title">${escapeHtml(title)}</span>
        ${subtitle ? `<span class="pop-item-ws">${escapeHtml(subtitle)}</span>` : ""}
      </span>
      ${state.newModalScope === key ? SVG_CHECK : ""}
    `;
    btn.addEventListener("click", () => {
      state.newModalScope = key;
      renderNewThreadPopover();
    });
    wsList.appendChild(btn);
  };

  for (const ws of workspaces) {
    addOption(ws.root_path, ws.workspace_name || ws.root_path, ws.root_path);
  }
  addOption("__scratch__", L.newChannelScratch, "");
  elNewThreadPopover.appendChild(wsList);

  const actions = document.createElement("div");
  actions.className = "new-actions";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "new-cancel-btn";
  cancelBtn.textContent = L.newChannelCancel;
  cancelBtn.addEventListener("click", closePopovers);
  actions.appendChild(cancelBtn);

  const createBtn = document.createElement("button");
  createBtn.type = "button";
  createBtn.className = "send-btn";
  createBtn.textContent = L.newChannelCreate;
  createBtn.addEventListener("click", () => {
    const rawName = nameInput.value.trim().replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, "-") || defaultNewChannelName();
    const isScratch = state.newModalScope === "__scratch__";
    const pickedWs = isScratch ? null : workspaces.find((w) => w.root_path === state.newModalScope);
    state.draftChannel = {
      name: rawName,
      in_workspace: Boolean(pickedWs),
      cwd: pickedWs ? pickedWs.root_path : "",
      workspace_name: pickedWs ? pickedWs.workspace_name : "",
      sandbox: pickedWs ? "workspace-write" : "read-only",
    };
    state.selectedThread = rawName;
    state.sandboxOverride = state.draftChannel.sandbox;
    state.lastSignature = "";
    closePopovers();
    render(true);
    elComposerInput.focus();
    showToast(L.newChannelReady(rawName));
  });
  actions.appendChild(createBtn);
  elNewThreadPopover.appendChild(actions);

  requestAnimationFrame(() => nameInput.select());
}

function togglePopover(kind) {
  if (state.openPopover === kind) {
    closePopovers();
    return;
  }
  closePopovers();
  state.openPopover = kind;
  if (kind === "thread") {
    renderThreadPopover();
    elThreadPopover.hidden = false;
    positionPopover(elThreadPopover, elThreadTrigger, false);
    elThreadTrigger.setAttribute("aria-expanded", "true");
  } else if (kind === "new") {
    renderNewThreadPopover();
    elNewThreadPopover.hidden = false;
    positionPopover(elNewThreadPopover, elNewThreadBtn, false);
    elNewThreadBtn.setAttribute("aria-expanded", "true");
  } else if (kind === "config") {
    renderConfigPopover();
    elConfigPopover.hidden = false;
    positionPopover(elConfigPopover, elConfigTrigger, true);
    elConfigTrigger.setAttribute("aria-expanded", "true");
  }
}

async function saveCodexConfig(nextModel, nextEffort) {
  if (state.savingConfig || state.mockMode) return;
  const L = t();
  state.savingConfig = true;
  if (state.openPopover === "config") renderConfigPopover();
  try {
    const args = { reasoning_effort: nextEffort };
    if (nextModel) args.model = nextModel;
    const res = await app.callServerTool({
      name: "codex_live_set_config",
      arguments: args,
    });
    if (res?.structuredContent?.codex_config && state.snapshot) {
      state.snapshot.codex_config = res.structuredContent.codex_config;
    }
    renderChrome(state.snapshot);
    if (state.openPopover === "config") renderConfigPopover();
    const display =
      (state.snapshot?.codex_config?.models || []).find((m) => m.slug === nextModel)?.display_name ||
      nextModel ||
      "Codex";
    showToast(L.savedToast(display, nextEffort));
  } catch (err) {
    showToast(L.saveFailed(err?.message || err));
  } finally {
    state.savingConfig = false;
    if (state.openPopover === "config") renderConfigPopover();
  }
}

async function cancelRunningJob(jobId) {
  if (!jobId || state.cancellingJobId || state.mockMode) return;
  const L = t();
  state.cancellingJobId = jobId;
  render(true, { preserveScroll: true });
  try {
    await app.callServerTool({
      name: "codex_live_cancel_job",
      arguments: { job_id: jobId },
    });
    showToast(L.stoppedToast);
    await pollState(true);
  } catch (err) {
    showToast(L.stopFailed(err?.message || err));
  } finally {
    state.cancellingJobId = "";
    render(true, { preserveScroll: true });
  }
}

function resolveComposerContext(snap) {
  const activeName = state.draftChannel?.name || state.selectedThread || snap?.selected_thread || "";
  const existing = (snap?.threads || []).find((x) => x.name === activeName);
  if (state.draftChannel && state.draftChannel.name === activeName && !existing) {
    return {
      isDraft: true,
      thread: state.draftChannel.name,
      in_workspace: state.draftChannel.in_workspace,
      cwd: state.draftChannel.cwd,
      workspace_name: state.draftChannel.workspace_name,
      hasRunning: false,
    };
  }
  if (existing) {
    const jobs = snap?.jobs || [];
    const hasRunning =
      existing.running_count > 0 ||
      jobs.some((j) => j.thread === existing.name && j.status === "running");
    return {
      isDraft: false,
      thread: existing.name,
      in_workspace: Boolean(existing.in_workspace),
      cwd: existing.cwd || "",
      workspace_name: existing.workspace_name || "",
      hasRunning,
    };
  }
  return {
    isDraft: true,
    thread: activeName || "default",
    in_workspace: false,
    cwd: "",
    workspace_name: "",
    hasRunning: false,
  };
}

function renderComposer(snap) {
  const L = t();
  const ctx = resolveComposerContext(snap);
  const canWrite = ctx.in_workspace;
  const effectiveSandbox = canWrite
    ? state.sandboxOverride === "read-only"
      ? "read-only"
      : "workspace-write"
    : "read-only";

  elNewThreadBtn.title = L.newChannelTooltip;
  elComposerSandbox.textContent =
    effectiveSandbox === "workspace-write" ? L.sandboxWrite : L.sandboxRead;
  elComposerSandbox.className = `composer-pill ${
    effectiveSandbox === "workspace-write" ? "is-write" : "is-readonly"
  }`;
  elComposerSandbox.disabled = !canWrite || state.sendingPrompt || ctx.hasRunning;
  elComposerSandbox.title = canWrite ? L.sandboxToggleTip : L.sandboxLockedTip;

  const targetText = ctx.workspace_name
    ? ctx.workspace_name === ctx.thread
      ? ctx.thread
      : `${ctx.thread} · ${ctx.workspace_name}`
    : `${ctx.thread} · ${L.readOnlyWs}`;
  elComposerTarget.textContent = targetText;
  elComposerTarget.title = ctx.cwd || targetText;

  elComposerInput.placeholder = ctx.hasRunning
    ? L.composerRunningPlaceholder
    : L.composerPlaceholder;
  elComposerInput.disabled = state.sendingPrompt;

  const hasText = elComposerInput.value.trim().length > 0;
  elComposerSend.disabled = state.sendingPrompt || ctx.hasRunning || !hasText;
  elComposerSendLabel.textContent = state.sendingPrompt
    ? L.sendingBtn
    : ctx.hasRunning
      ? L.runningBtn
      : L.sendBtn;
}

function autoSizeComposer() {
  elComposerInput.style.height = "auto";
  elComposerInput.style.height = `${Math.min(120, Math.max(22, elComposerInput.scrollHeight))}px`;
}

async function sendDirectPrompt() {
  if (state.sendingPrompt || state.mockMode) return;
  const prompt = elComposerInput.value.trim();
  if (!prompt) return;
  const L = t();
  const ctx = resolveComposerContext(state.snapshot);
  if (ctx.hasRunning) return;

  const effectiveSandbox = ctx.in_workspace
    ? state.sandboxOverride === "read-only"
      ? "read-only"
      : "workspace-write"
    : "read-only";

  state.sendingPrompt = true;
  renderComposer(state.snapshot);

  try {
    const args = {
      prompt,
      thread: ctx.thread,
      sandbox: effectiveSandbox,
    };
    if (ctx.isDraft) {
      args.new_session = true;
      args.in_workspace = ctx.in_workspace;
      if (ctx.in_workspace && ctx.cwd) args.cwd = ctx.cwd;
    }

    const res = await app.callServerTool({
      name: "codex_live_send",
      arguments: args,
    });
    if (res?.isError) {
      const errMsg = res.content?.[0]?.text || "Unknown error";
      showToast(L.sendErrToast(errMsg));
      return;
    }
    elComposerInput.value = "";
    autoSizeComposer();
    state.selectedThread = res?.structuredContent?.thread || ctx.thread;
    state.draftChannel = null;
    state.lastSignature = "";
    showToast(L.sentToast(state.selectedThread));
    await pollState(true);
  } catch (err) {
    showToast(L.sendErrToast(err?.message || err));
  } finally {
    state.sendingPrompt = false;
    renderComposer(state.snapshot);
  }
}

function renderChrome(snap) {
  if (!snap) return;
  const L = t();

  document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  elLangBtn.textContent = L.langTag;
  elLangBtn.title = L.langTip;
  elModeAll.textContent = L.modeAll;
  elModeLatest.textContent = L.modeLatest;

  const hasRunning = Number(snap.running_count || 0) > 0;
  elDot.className = `brand-dot${hasRunning ? " running" : ""}`;

  const activeThread = state.draftChannel?.name || snap.selected_thread || state.selectedThread || "";
  const curThreadObj = (snap.threads || []).find((x) => x.name === activeThread);
  elThreadLabel.textContent = curThreadObj
    ? `${curThreadObj.name} (${curThreadObj.job_count})`
    : activeThread || L.noChannels;

  const cfg = snap.codex_config;
  if (cfg) {
    const modelObj = (cfg.models || []).find((m) => m.slug === cfg.model);
    elConfigModelText.textContent = modelObj?.display_name || cfg.model || "Codex";
    elConfigEffortText.textContent = cfg.reasoning_effort || "medium";
  }

  const quota = snap.quota;
  const parts = [];
  const barClass = (rem) => (rem <= 15 ? "danger" : rem <= 35 ? "warn" : "");

  const sampledStr = quota?.sampled_at ? fmtTime(quota.sampled_at) : "";
  const isLiveQuota = quota?.source === "live";
  if (quota?.primary) {
    const rem = Math.round(quota.primary.remaining_percent);
    const resetStr = fmtResetTime(quota.primary.resets_at);
    const tip = L.q5hTip(
      quota.primary.used_percent,
      quota.primary.remaining_percent,
      resetStr,
      sampledStr,
      Boolean(quota.primary.reset_elapsed),
      isLiveQuota
    );
    parts.push(`
      <span class="q-metric" title="${escapeHtml(tip)}">
        <span class="q-label">${escapeHtml(L.q5hLabel)}</span>
        <span class="q-track"><span class="q-fill ${barClass(rem)}" style="width:${rem}%"></span></span>
        <span class="q-val">${rem}%</span>
      </span>
    `);
  }
  if (quota?.secondary) {
    const rem = Math.round(quota.secondary.remaining_percent);
    const resetStr = fmtResetTime(quota.secondary.resets_at);
    const tip = L.q7dTip(
      quota.secondary.used_percent,
      quota.secondary.remaining_percent,
      resetStr,
      sampledStr,
      Boolean(quota.secondary.reset_elapsed),
      isLiveQuota
    );
    parts.push(`
      <span class="q-metric" title="${escapeHtml(tip)}">
        <span class="q-label">${escapeHtml(L.q7dLabel)}</span>
        <span class="q-track"><span class="q-fill ${barClass(rem)}" style="width:${rem}%"></span></span>
        <span class="q-val">${rem}%</span>
      </span>
    `);
  }
  if (quota?.context) {
    const pct = Math.round(quota.context.used_percent);
    const tip = L.qCtxTip(
      fmtTokens(quota.context.used_tokens),
      fmtTokens(quota.context.window_tokens),
      quota.context.used_percent
    );
    parts.push(`
      <span class="q-metric" title="${escapeHtml(tip)}">
        <span class="q-label">${escapeHtml(L.qCtxLabel)}</span>
        <span class="q-track"><span class="q-fill ctx" style="width:${pct}%"></span></span>
        <span class="q-val">${pct}%</span>
      </span>
    `);
  }
  if (quota?.plan_type) {
    parts.push(`<span class="plan-tag">${escapeHtml(quota.plan_type)}</span>`);
  }

  elQuotaStrip.innerHTML =
    parts.length > 0
      ? parts.join("")
      : `<span class="quota-placeholder">${escapeHtml(
          snap.db_missing ? L.dbMissing : L.noQuotaYet
        )}</span>`;

  elModeAll.classList.toggle("active", state.viewMode === "all");
  elModeAll.setAttribute("aria-selected", String(state.viewMode === "all"));
  elModeLatest.classList.toggle("active", state.viewMode === "latest");
  elModeLatest.setAttribute("aria-selected", String(state.viewMode === "latest"));
  elAutoBtn.classList.toggle("active", state.autoPoll);

  const allJobs =
    state.draftChannel &&
    !(snap.threads || []).some((x) => x.name === state.draftChannel.name)
      ? []
      : snap.jobs || [];
  const runningJob = [...allJobs].reverse().find((j) => j.status === "running");
  if (runningJob) {
    const elapsed = fmtDuration(runningJob.created_at, null);
    const age = fmtRelativeAge(runningJob.last_activity_at);
    const deadTag = runningJob.pid_alive === false ? L.deadTag : "";
    const detail =
      localizeRolloutAction(runningJob) || runningJob.active_command || L.workingFallback;
    elLiveBannerText.textContent = L.runningBanner(elapsed, deadTag, age, detail);
    elLiveBanner.classList.toggle("is-dead", runningJob.pid_alive === false);
    elLiveBanner.hidden = false;
  } else {
    elLiveBanner.classList.remove("is-dead");
    elLiveBanner.hidden = true;
  }

  renderComposer(snap);
}

function computeSignature(snap) {
  if (!snap) return "";
  return JSON.stringify({
    l: state.lang,
    t: snap.selected_thread,
    m: state.viewMode,
    q: [
      snap.quota?.primary?.remaining_percent ?? null,
      snap.quota?.primary?.reset_elapsed ?? false,
      snap.quota?.secondary?.remaining_percent ?? null,
      snap.quota?.secondary?.reset_elapsed ?? false,
      snap.quota?.context?.used_percent ?? null,
      snap.quota?.sampled_at || "",
    ],
    th: (snap.threads || []).map((x) => [x.name, x.running_count, x.job_count, x.workspace_name]),
    j: (snap.jobs || []).map((j) => [
      j.job_id,
      j.status,
      j.pid_alive,
      j.last_activity_at || "",
      j.reply?.length || 0,
      j.error?.length || 0,
      j.timeline?.length || 0,
      j.commentaries?.length || 0,
      j.commentaries?.[j.commentaries.length - 1]?.id || "",
      j.commands_total || 0,
      j.failed_command_count || 0,
      j.active_command || "",
      j.rollout_action || "",
      j.latest_output_preview || "",
    ]),
  });
}

function isNearBottom(el) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 90;
}

function isCardCollapsed(job) {
  if (state.collapsedCards.has(job.job_id)) {
    return state.collapsedCards.get(job.job_id);
  }
  const hasContent = Boolean(job.reply) || (job.commentaries || []).length > 0;
  return job.status === "failed" && !hasContent;
}

function buildPhases(timeline) {
  const blocks = [];
  let pendingSteps = [];
  let commCounter = 0;

  const flushSteps = () => {
    if (pendingSteps.length === 0) return;
    const items = pendingSteps;
    pendingSteps = [];
    let cmdCount = 0;
    let failedCount = 0;
    let runningCount = 0;
    let fileCount = 0;
    for (const it of items) {
      if (it.kind === "command") {
        cmdCount += 1;
        if (it.status === "in_progress") runningCount += 1;
        else if (it.status === "failed" || (it.exit_code !== null && it.exit_code !== 0)) {
          failedCount += 1;
        }
      } else if (it.kind === "file_change") {
        fileCount += (it.changes || []).length;
      }
    }
    blocks.push({
      type: "steps",
      groupIdx: blocks.length,
      items,
      cmdCount,
      failedCount,
      runningCount,
      fileCount,
    });
  };

  for (const ev of timeline || []) {
    if (ev.kind === "commentary") {
      flushSteps();
      commCounter += 1;
      blocks.push({ type: "commentary", commIdx: commCounter, item: ev });
    } else if (ev.kind === "error") {
      flushSteps();
      blocks.push({ type: "error", item: ev });
    } else if (ev.kind === "command" || ev.kind === "file_change") {
      pendingSteps.push(ev);
    }
  }
  flushSteps();
  return { blocks, totalCommentaries: commCounter };
}

function shortFileName(p) {
  if (!p) return "";
  const norm = String(p).replace(/\\/g, "/");
  const segs = norm.split("/").filter(Boolean);
  if (segs.length <= 2) return norm;
  return `…/${segs.slice(-2).join("/")}`;
}

function render(force = false, { preserveScroll = false } = {}) {
  const snap = state.snapshot;
  if (!snap) return;
  const L = t();

  renderChrome(snap);

  const sig = computeSignature(snap);
  if (!force && sig === state.lastSignature) return;
  state.lastSignature = sig;

  const allJobs =
    state.draftChannel &&
    !(snap.threads || []).some((x) => x.name === state.draftChannel.name)
      ? []
      : snap.jobs || [];
  const prevScrollTop = elFeed.scrollTop;
  const stickBottom = !preserveScroll && isNearBottom(elFeed);
  const jobsToShow =
    state.viewMode === "latest" && allJobs.length > 0 ? [allJobs[allJobs.length - 1]] : allJobs;

  elFeed.innerHTML = "";

  const canMessage = Boolean(state.hostCaps?.message);
  const canContext = Boolean(state.hostCaps?.updateModelContext);

  if (jobsToShow.length === 0) {
    const setup = snap.setup_info || {};
    const wsCount = Number(setup.registered_workspaces_count || 0);
    const cfgOk = Boolean(setup.codex_config_exists);
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML = `
      <h3>${escapeHtml(L.emptyTitle)}</h3>
      <div class="empty-desc">${escapeHtml(L.emptyDesc)}</div>
      <div class="empty-chips">
        <span class="setup-chip ${wsCount > 0 ? "ok" : "warn"}">${escapeHtml(
          wsCount > 0 ? L.setupWsOk(wsCount) : L.setupWsNone
        )}</span>
        <span class="setup-chip ${cfgOk ? "ok" : "warn"}">${escapeHtml(
          cfgOk ? L.setupCfgOk : L.setupCfgNone
        )}</span>
      </div>
      <div class="empty-tip">${escapeHtml(L.emptyTip)}</div>
    `;
    if (canMessage) {
      const sBtn = document.createElement("button");
      sBtn.type = "button";
      sBtn.className = "starter-btn";
      sBtn.textContent = L.starterBtn;
      sBtn.addEventListener("click", async () => {
        try {
          await app.sendMessage({
            role: "user",
            content: [{ type: "text", text: L.starterPrompt }],
          });
        } catch {
          showToast(L.sendFailed);
        }
      });
      empty.appendChild(sBtn);
    }
    elFeed.appendChild(empty);
    return;
  }

  for (let idx = 0; idx < jobsToShow.length; idx++) {
    const job = jobsToShow[idx];
    const turnNum = state.viewMode === "latest" ? allJobs.length : idx + 1;
    const isRunning = job.status === "running";
    const isFailed = job.status === "failed";
    const collapsed = isCardCollapsed(job);

    const card = document.createElement("article");
    card.className = `turn-card${isRunning ? " is-running" : ""}${isFailed ? " is-failed" : ""}${
      collapsed ? " is-collapsed" : ""
    }`;

    const duration = fmtDuration(job.created_at, isRunning ? null : job.updated_at);
    const shortId = job.job_id.slice(-6);

    let cacheChipHtml = "";
    if (job.usage?.input_tokens > 0) {
      const inTok = Number(job.usage.input_tokens);
      const cached = Number(job.usage.cached_input_tokens || 0);
      const hitPct = Math.round((cached / inTok) * 100);
      const tip = L.cacheTip(
        inTok.toLocaleString(),
        cached.toLocaleString(),
        Number(job.usage.output_tokens || 0).toLocaleString()
      );
      cacheChipHtml = `<span class="cache-chip" title="${escapeHtml(tip)}">${escapeHtml(
        L.cacheChip(hitPct)
      )}</span>`;
    }

    const wsBadgeHtml = job.workspace_name
      ? `<span class="ws-badge" title="${escapeHtml(job.cwd || "")}">${escapeHtml(
          job.workspace_name
        )}</span>`
      : job.in_workspace === false
        ? `<span class="ws-badge readonly" title="${escapeHtml(job.cwd || "")}">${escapeHtml(
            L.readOnlyWs
          )}</span>`
        : "";

    const header = document.createElement("div");
    header.className = "turn-header";
    header.title = L.foldTip(collapsed);
    header.innerHTML = `
      <div class="turn-meta">
        ${collapsed ? SVG_CHEVRON_R : SVG_CHEVRON_D}
        <span class="status-dot ${escapeHtml(job.status)}" aria-hidden="true"></span>
        <span class="turn-title-text">${escapeHtml(L.turnNum(turnNum))}</span>
        <span class="status-text ${escapeHtml(job.status)}">${escapeHtml(
          statusLabel(job.status)
        )}</span>
        ${wsBadgeHtml ? `<span class="meta-sep">·</span>${wsBadgeHtml}` : ""}
        <span class="meta-sep">·</span>
        <span>${fmtTime(job.created_at)}</span>
        ${duration ? `<span class="meta-sep">·</span><span>${escapeHtml(duration)}</span>` : ""}
      </div>
      <div class="turn-right-meta">
        ${cacheChipHtml}
        <span class="turn-id">#${escapeHtml(shortId)}</span>
      </div>
    `;
    header.addEventListener("click", () => {
      state.collapsedCards.set(job.job_id, !collapsed);
      render(true, { preserveScroll: true });
    });
    card.appendChild(header);

    if (collapsed) {
      if (job.error) {
        const errFirst =
          job.error
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find(Boolean) || job.error;
        const preview = document.createElement("div");
        preview.className = "turn-collapse-preview";
        preview.textContent = errFirst;
        preview.addEventListener("click", () => {
          state.collapsedCards.set(job.job_id, false);
          render(true, { preserveScroll: true });
        });
        card.appendChild(preview);
      }
      elFeed.appendChild(card);
      continue;
    }

    const sectionsWrap = document.createElement("div");

    // 0. Live Health + Stop + Latest Output Snapshot
    if (isRunning) {
      const healthSec = document.createElement("div");
      healthSec.className = "turn-section live-health";

      const pidPill =
        job.pid_alive === false
          ? `<span class="health-pill dead">${escapeHtml(L.pidDead(job.pid))}</span>`
          : `<span class="health-pill ok">${escapeHtml(L.pidAlive(job.pid))}</span>`;

      const ageStr = fmtRelativeAge(job.last_activity_at);
      const lastTimeStr = fmtTime(job.last_activity_at);
      const heartbeatHtml = lastTimeStr
        ? `<span>${escapeHtml(L.lastActive(lastTimeStr, ageStr))}</span>`
        : "";

      const topRow = document.createElement("div");
      topRow.className = "live-health-row";
      topRow.innerHTML = `<div class="live-health-left">${pidPill}${heartbeatHtml}</div>`;

      const stopBtn = document.createElement("button");
      stopBtn.type = "button";
      stopBtn.className = "stop-btn";
      stopBtn.disabled = state.cancellingJobId === job.job_id;
      stopBtn.innerHTML = `${SVG_STOP}<span>${escapeHtml(
        state.cancellingJobId === job.job_id ? L.stoppingBtn : L.stopBtn
      )}</span>`;
      stopBtn.addEventListener("click", () => cancelRunningJob(job.job_id));
      topRow.appendChild(stopBtn);
      healthSec.appendChild(topRow);

      const actionStr = localizeRolloutAction(job);
      if (actionStr) {
        const actEl = document.createElement("div");
        actEl.className = "health-action";
        actEl.textContent = `${L.curStatus}${actionStr}`;
        healthSec.appendChild(actEl);
      } else if (job.active_command) {
        const actEl = document.createElement("div");
        actEl.className = "health-action";
        actEl.innerHTML = `${escapeHtml(L.curCmd)}<code>${escapeHtml(job.active_command)}</code>`;
        healthSec.appendChild(actEl);
      }

      if (job.latest_output_preview) {
        const snapBox = document.createElement("div");
        snapBox.className = "snapshot-box";
        snapBox.innerHTML = `
          <div class="snapshot-head">
            <span>${escapeHtml(L.latestSnapshot)}</span>
            <span class="snapshot-cmd" title="${escapeHtml(job.latest_output_command || "")}">${escapeHtml(
              job.latest_output_command || ""
            )}</span>
          </div>
          <pre class="snapshot-pre">${escapeHtml(job.latest_output_preview)}</pre>
        `;
        healthSec.appendChild(snapBox);
      }

      sectionsWrap.appendChild(healthSec);
    }

    // 1. Prompt Disclosure
    if (job.prompt) {
      const promptExpanded = state.expandedPrompts.has(job.job_id);
      const firstLine =
        job.prompt
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find(Boolean) || job.prompt;
      const sec = document.createElement("div");
      sec.className = "turn-section";

      const pBtn = document.createElement("button");
      pBtn.className = "disclosure-btn";
      pBtn.type = "button";
      pBtn.innerHTML = `
        ${promptExpanded ? SVG_CHEVRON_D : SVG_CHEVRON_R}
        <span class="disclosure-label">${escapeHtml(L.promptLabel)}</span>
        <span class="disclosure-preview">${escapeHtml(firstLine)}</span>
      `;
      pBtn.addEventListener("click", () => {
        if (state.expandedPrompts.has(job.job_id)) state.expandedPrompts.delete(job.job_id);
        else state.expandedPrompts.add(job.job_id);
        render(true, { preserveScroll: true });
      });
      sec.appendChild(pBtn);

      if (promptExpanded) {
        const pFull = document.createElement("div");
        pFull.className = "disclosure-body";
        pFull.textContent = job.prompt;
        sec.appendChild(pFull);
      }
      sectionsWrap.appendChild(sec);
    }

    // 2. Unified Chronological Process Timeline
    const timeline =
      Array.isArray(job.timeline) && job.timeline.length > 0
        ? job.timeline
        : (job.commentaries || []).map((c) => ({ kind: "commentary", ...c }));
    const { blocks, totalCommentaries } = buildPhases(timeline);
    const cmdTotal = job.commands_total || 0;
    const failedCmdCount = job.failed_command_count || 0;
    const fileChangeCount = job.file_change_count || 0;

    if (blocks.length > 0 || (isRunning && !job.reply)) {
      const sec = document.createElement("div");
      sec.className = "turn-section timeline-wrap";

      const head = document.createElement("div");
      head.className = "timeline-head";

      const headLeft = document.createElement("div");
      headLeft.className = "timeline-head-left";
      headLeft.innerHTML = `
        <span class="timeline-head-title">${escapeHtml(L.processHeader(totalCommentaries))}</span>
        ${cmdTotal > 0 ? `<span class="mini-pill neutral">${escapeHtml(L.cmdPill(cmdTotal))}</span>` : ""}
        ${failedCmdCount > 0 ? `<span class="mini-pill danger">${escapeHtml(L.failPill(failedCmdCount))}</span>` : ""}
        ${fileChangeCount > 0 ? `<span class="mini-pill info">${escapeHtml(L.filePill(fileChangeCount))}</span>` : ""}
      `;
      head.appendChild(headLeft);

      const headActions = document.createElement("div");
      headActions.className = "timeline-head-actions";

      const stepGroups = blocks.filter((b) => b.type === "steps");
      const allGroupsExpanded =
        stepGroups.length > 0 &&
        stepGroups.every((g) => state.expandedGroups.has(`${job.job_id}:${g.groupIdx}`));

      if (failedCmdCount > 0) {
        const failBtn = document.createElement("button");
        failBtn.type = "button";
        failBtn.className = "link-btn danger";
        failBtn.textContent = L.expandFailed;
        failBtn.addEventListener("click", () => {
          state.expandedCommentaries.add(job.job_id);
          for (const g of stepGroups) {
            if (g.failedCount > 0) {
              state.expandedGroups.add(`${job.job_id}:${g.groupIdx}`);
              for (const it of g.items) {
                if (
                  it.kind === "command" &&
                  (it.status === "failed" || (it.exit_code !== null && it.exit_code !== 0))
                ) {
                  state.expandedCmdItems.add(`${job.job_id}:${it.id}`);
                }
              }
            }
          }
          render(true, { preserveScroll: true });
        });
        headActions.appendChild(failBtn);
      }

      if (stepGroups.length > 0) {
        const expCmdsBtn = document.createElement("button");
        expCmdsBtn.type = "button";
        expCmdsBtn.className = "link-btn";
        expCmdsBtn.textContent = allGroupsExpanded ? L.collapseSteps : L.expandSteps;
        expCmdsBtn.addEventListener("click", () => {
          if (allGroupsExpanded) {
            for (const g of stepGroups) state.expandedGroups.delete(`${job.job_id}:${g.groupIdx}`);
          } else {
            state.expandedCommentaries.add(job.job_id);
            for (const g of stepGroups) state.expandedGroups.add(`${job.job_id}:${g.groupIdx}`);
          }
          render(true, { preserveScroll: true });
        });
        headActions.appendChild(expCmdsBtn);
      }

      const showAllC = isRunning || !job.reply || state.expandedCommentaries.has(job.job_id);
      if (!isRunning && job.reply && totalCommentaries > 3) {
        const tBtn = document.createElement("button");
        tBtn.type = "button";
        tBtn.className = "link-btn";
        tBtn.textContent = showAllC ? L.onlyRecent3 : L.showAllUpdates(totalCommentaries);
        tBtn.addEventListener("click", () => {
          if (state.expandedCommentaries.has(job.job_id))
            state.expandedCommentaries.delete(job.job_id);
          else state.expandedCommentaries.add(job.job_id);
          render(true, { preserveScroll: true });
        });
        headActions.appendChild(tBtn);
      }

      head.appendChild(headActions);
      sec.appendChild(head);

      const list = document.createElement("div");
      list.className = "timeline-list";

      if (blocks.length === 0) {
        list.innerHTML = `
          <div class="timeline-row is-live">
            <div class="timeline-rail"><span class="timeline-node" aria-hidden="true"></span></div>
            <div class="timeline-body">
              <div class="timeline-content" style="color:var(--fg-muted);">${escapeHtml(
                L.codexBooting
              )}</div>
            </div>
          </div>
        `;
      } else {
        let startBlockIdx = 0;
        let hiddenCommCount = 0;
        if (!showAllC && totalCommentaries > 3) {
          let seenFromEnd = 0;
          for (let bi = blocks.length - 1; bi >= 0; bi--) {
            if (blocks[bi].type === "commentary") {
              seenFromEnd += 1;
              if (seenFromEnd === 3) {
                startBlockIdx = bi;
                break;
              }
            }
          }
          hiddenCommCount = totalCommentaries - 3;
        }

        if (hiddenCommCount > 0) {
          const expandEarlyBtn = document.createElement("button");
          expandEarlyBtn.type = "button";
          expandEarlyBtn.className = "timeline-collapsed-bar";
          expandEarlyBtn.innerHTML = `
            <span>${escapeHtml(L.foldedEarlier(hiddenCommCount))}</span>
            <span style="color:var(--accent);font-weight:600;">${escapeHtml(L.expandAll)}</span>
          `;
          expandEarlyBtn.addEventListener("click", () => {
            state.expandedCommentaries.add(job.job_id);
            render(true, { preserveScroll: true });
          });
          list.appendChild(expandEarlyBtn);
        }

        const visibleBlocks = blocks.slice(startBlockIdx);
        let lastCommBlock = null;
        for (let bi = visibleBlocks.length - 1; bi >= 0; bi--) {
          if (visibleBlocks[bi].type === "commentary") {
            lastCommBlock = visibleBlocks[bi];
            break;
          }
        }

        for (const blk of visibleBlocks) {
          if (blk.type === "commentary") {
            const isLastLive = isRunning && blk === lastCommBlock;
            const row = document.createElement("div");
            row.className = `timeline-row${isLastLive ? " is-live" : ""}`;
            const tsText = blk.item.timestamp ? fmtTime(blk.item.timestamp) : "";
            row.innerHTML = `
              <div class="timeline-rail"><span class="timeline-node" aria-hidden="true"></span></div>
              <div class="timeline-body">
                <div class="timeline-meta-line">
                  <span class="timeline-step-idx">#${blk.commIdx}</span>
                  ${tsText ? `<span>${escapeHtml(tsText)}</span>` : ""}
                  ${
                    isLastLive
                      ? `<span style="color:var(--success);font-weight:600;">${escapeHtml(
                          L.latestUpdate
                        )}</span>`
                      : ""
                  }
                </div>
                <div class="timeline-content md">${renderMarkdown(blk.item.text)}</div>
              </div>
            `;
            list.appendChild(row);
          } else if (blk.type === "error") {
            const errBox = document.createElement("div");
            errBox.className = "timeline-error";
            errBox.textContent = blk.item.message || "";
            list.appendChild(errBox);
          } else if (blk.type === "steps") {
            const groupKey = `${job.job_id}:${blk.groupIdx}`;
            const groupExpanded = state.expandedGroups.has(groupKey);
            const grp = document.createElement("div");
            grp.className = `step-group${blk.failedCount > 0 ? " has-failed" : ""}${
              blk.runningCount > 0 ? " has-running" : ""
            }`;

            const toggle = document.createElement("button");
            toggle.type = "button";
            toggle.className = "step-group-toggle";
            const lastCmd = [...blk.items].reverse().find((it) => it.kind === "command");
            const previewLabel = lastCmd ? lastCmd.label : "";
            const sumText = L.stepSummary(
              blk.cmdCount,
              blk.fileCount,
              blk.runningCount,
              blk.failedCount
            );
            toggle.innerHTML = `
              ${groupExpanded ? SVG_CHEVRON_D : SVG_CHEVRON_R}
              ${SVG_TERM}
              <span style="font-weight:600;color:${
                blk.failedCount > 0
                  ? "var(--danger)"
                  : blk.runningCount > 0
                    ? "var(--success)"
                    : "var(--fg)"
              }">${escapeHtml(sumText)}</span>
              ${
                previewLabel && !groupExpanded
                  ? `<span class="step-group-summary" title="${escapeHtml(
                      previewLabel
                    )}">· ${escapeHtml(previewLabel)}</span>`
                  : ""
              }
            `;
            toggle.addEventListener("click", () => {
              if (state.expandedGroups.has(groupKey)) state.expandedGroups.delete(groupKey);
              else state.expandedGroups.add(groupKey);
              render(true, { preserveScroll: true });
            });
            grp.appendChild(toggle);

            if (groupExpanded) {
              const itemsWrap = document.createElement("div");
              itemsWrap.className = "step-group-items";

              for (const it of blk.items) {
                if (it.kind === "command") {
                  const cmdKey = `${job.job_id}:${it.id}`;
                  const isCmdFailed =
                    it.status === "failed" || (it.exit_code !== null && it.exit_code !== 0);
                  const isCmdRunning = it.status === "in_progress";
                  const cmdExpanded = isCmdFailed
                    ? !state.collapsedCmdItems.has(cmdKey)
                    : state.expandedCmdItems.has(cmdKey);

                  const cBox = document.createElement("div");
                  cBox.className = `cmd-item${isCmdFailed ? " is-failed" : ""}${
                    isCmdRunning ? " is-running" : ""
                  }`;

                  const cHead = document.createElement("button");
                  cHead.type = "button";
                  cHead.className = "cmd-item-btn";
                  const statusBadge = isCmdRunning
                    ? `<span class="cmd-status run">${escapeHtml(L.cmdRunning)}</span>`
                    : isCmdFailed
                      ? `<span class="cmd-status fail">exit ${it.exit_code ?? "?"}</span>`
                      : `<span class="cmd-status ok">exit ${it.exit_code ?? 0}</span>`;
                  cHead.innerHTML = `
                    ${cmdExpanded ? SVG_CHEVRON_D : SVG_CHEVRON_R}
                    <span class="cmd-item-label" title="${escapeHtml(
                      it.command || it.label
                    )}">$ ${escapeHtml(it.label || L.emptyCmd)}</span>
                    ${statusBadge}
                  `;
                  cHead.addEventListener("click", () => {
                    if (isCmdFailed) {
                      if (state.collapsedCmdItems.has(cmdKey))
                        state.collapsedCmdItems.delete(cmdKey);
                      else state.collapsedCmdItems.add(cmdKey);
                    } else {
                      if (state.expandedCmdItems.has(cmdKey)) state.expandedCmdItems.delete(cmdKey);
                      else state.expandedCmdItems.add(cmdKey);
                    }
                    render(true, { preserveScroll: true });
                  });
                  cBox.appendChild(cHead);

                  if (cmdExpanded) {
                    const detail = document.createElement("div");
                    detail.className = "cmd-detail";

                    if (it.command) {
                      const dHead = document.createElement("div");
                      dHead.className = "cmd-detail-head";
                      dHead.innerHTML = `<span>${escapeHtml(L.fullCommand)}</span>`;
                      const cpBtn = document.createElement("button");
                      cpBtn.type = "button";
                      cpBtn.className = "link-btn";
                      cpBtn.textContent = L.copy;
                      cpBtn.addEventListener("click", async () => {
                        try {
                          await navigator.clipboard.writeText(it.command);
                          showToast(L.copiedCmd);
                        } catch {
                          showToast(L.copyFailed);
                        }
                      });
                      dHead.appendChild(cpBtn);
                      detail.appendChild(dHead);

                      const cmdPre = document.createElement("pre");
                      cmdPre.className = "cmd-pre";
                      cmdPre.textContent = it.command;
                      detail.appendChild(cmdPre);
                    }

                    if (it.output) {
                      const oHead = document.createElement("div");
                      oHead.className = "cmd-detail-head";
                      oHead.innerHTML = `<span>${escapeHtml(L.cmdOutput)}</span>`;
                      const cpOutBtn = document.createElement("button");
                      cpOutBtn.type = "button";
                      cpOutBtn.className = "link-btn";
                      cpOutBtn.textContent = L.copyOutput;
                      cpOutBtn.addEventListener("click", async () => {
                        try {
                          await navigator.clipboard.writeText(it.output);
                          showToast(L.copiedOut);
                        } catch {
                          showToast(L.copyFailed);
                        }
                      });
                      oHead.appendChild(cpOutBtn);
                      detail.appendChild(oHead);

                      const outPre = document.createElement("pre");
                      outPre.className = "cmd-pre is-out";
                      outPre.textContent = it.output;
                      detail.appendChild(outPre);
                    } else {
                      const noOut = document.createElement("div");
                      noOut.style.cssText = "font-size:11px;color:var(--fg-dim);";
                      noOut.textContent = isCmdRunning ? L.noOutputRunning : L.noOutputDone;
                      detail.appendChild(noOut);
                    }

                    cBox.appendChild(detail);
                  }
                  itemsWrap.appendChild(cBox);
                } else if (it.kind === "file_change") {
                  const fcBox = document.createElement("div");
                  fcBox.className = "fc-item";
                  fcBox.innerHTML = `<div class="fc-title">${escapeHtml(
                    L.fileChangesTitle((it.changes || []).length)
                  )}</div>`;
                  const fcList = document.createElement("div");
                  fcList.className = "fc-list";
                  for (const ch of it.changes || []) {
                    const fBtn = document.createElement("button");
                    fBtn.type = "button";
                    fBtn.className = "fc-file-btn";
                    fBtn.title = ch.path;
                    const kindLabel = L.fcKind[ch.kind] || L.fcKind.update;
                    fBtn.innerHTML = `
                      ${SVG_FILE}
                      <span class="fc-kind">${escapeHtml(kindLabel)}</span>
                      <span class="fc-path">${escapeHtml(shortFileName(ch.path))}</span>
                    `;
                    fBtn.addEventListener("click", () => openHref(ch.path, job.cwd));
                    fcList.appendChild(fBtn);
                  }
                  fcBox.appendChild(fcList);
                  itemsWrap.appendChild(fcBox);
                }
              }
              grp.appendChild(itemsWrap);
            }

            list.appendChild(grp);
          }
        }
      }

      sec.appendChild(list);
      sectionsWrap.appendChild(sec);
    }

    // 3. Final Reply
    if (job.reply) {
      const sec = document.createElement("div");
      sec.className = "turn-section reply-section";
      sec.innerHTML = `
        <div class="reply-head">
          <span class="reply-title">${escapeHtml(L.finalReplyTitle)}</span>
          <span class="tabular" style="color:var(--fg-dim);font-size:11.5px;">${fmtTime(
            job.updated_at
          )}</span>
        </div>
        <div class="md">${renderMarkdown(job.reply)}</div>
      `;
      sectionsWrap.appendChild(sec);
    }

    // 4. Top-level Job Error
    if (job.error) {
      const hasSameInlineErr = timeline.some(
        (ev) => ev.kind === "error" && ev.message && job.error.includes(ev.message.slice(0, 60))
      );
      if (!hasSameInlineErr || timeline.length <= 1) {
        const sec = document.createElement("div");
        sec.className = "turn-section error-section";
        sec.textContent = job.error;
        sectionsWrap.appendChild(sec);
      }
    }

    // 5. Non-fatal Warnings
    const warnings = job.log_warnings || [];
    if (warnings.length > 0) {
      const wExpanded = state.expandedWarnings.has(job.job_id);
      const sec = document.createElement("div");
      sec.className = "turn-section";
      const wBtn = document.createElement("button");
      wBtn.type = "button";
      wBtn.className = "warn-btn";
      wBtn.innerHTML = `
        ${wExpanded ? SVG_CHEVRON_D : SVG_CHEVRON_R}
        ${SVG_WARN}
        <span>${escapeHtml(L.warningsToggle(warnings.length))}</span>
      `;
      wBtn.addEventListener("click", () => {
        if (state.expandedWarnings.has(job.job_id)) state.expandedWarnings.delete(job.job_id);
        else state.expandedWarnings.add(job.job_id);
        render(true, { preserveScroll: true });
      });
      sec.appendChild(wBtn);
      if (wExpanded) {
        const wBody = document.createElement("div");
        wBody.className = "warn-body";
        wBody.textContent = warnings.join("\n\n");
        sec.appendChild(wBody);
      }
      sectionsWrap.appendChild(sec);
    }

    // 6. Action Footer
    const commentaries = job.commentaries || [];
    const copyText =
      job.reply ||
      (commentaries.length > 0 ? commentaries.map((c) => c.text).join("\n\n") : job.error || "");

    if (copyText) {
      const actions = document.createElement("div");
      actions.className = "turn-section turn-actions";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "act-btn";
      copyBtn.innerHTML = `${SVG_COPY}<span>${escapeHtml(L.copyRaw)}</span>`;
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(copyText);
          showToast(L.copiedRaw);
        } catch {
          showToast(L.copyFailed);
        }
      });
      actions.appendChild(copyBtn);

      if (canContext) {
        const ctxBtn = document.createElement("button");
        ctxBtn.type = "button";
        ctxBtn.className = "act-btn";
        ctxBtn.innerHTML = `${SVG_PAPERCLIP}<span>${escapeHtml(L.attachNext)}</span>`;
        ctxBtn.addEventListener("click", async () => {
          try {
            await app.updateModelContext({
              content: [
                {
                  type: "text",
                  text: `[Codex ${job.thread} #${shortId} (${job.status})]\n${copyText}`,
                  _meta: {
                    "com.google.antigravity/ui": {
                      label: `Codex #${shortId}`,
                    },
                  },
                },
              ],
            });
            showToast(L.attachedToast);
          } catch {
            showToast(L.attachFailed);
          }
        });
        actions.appendChild(ctxBtn);
      }

      if (canMessage && job.reply) {
        const askBtn = document.createElement("button");
        askBtn.type = "button";
        askBtn.className = "act-btn";
        askBtn.innerHTML = `${SVG_CHECK_CIRCLE}<span>${escapeHtml(L.askReview)}</span>`;
        askBtn.addEventListener("click", async () => {
          try {
            await app.sendMessage({
              role: "user",
              content: [
                {
                  type: "text",
                  text: L.reviewPrompt(job.thread, job.job_id),
                },
              ],
            });
            showToast(L.reviewSent);
          } catch {
            showToast(L.sendFailed);
          }
        });
        actions.appendChild(askBtn);
      }

      sectionsWrap.appendChild(actions);
    }

    sectionsWrap.addEventListener("click", (ev) => {
      const a = ev.target.closest("a[data-href]");
      if (!a) return;
      ev.preventDefault();
      openHref(a.getAttribute("data-href"), job.cwd);
    });

    card.appendChild(sectionsWrap);
    elFeed.appendChild(card);
  }

  if (stickBottom && !state.mockMode) {
    requestAnimationFrame(() => {
      elFeed.scrollTop = elFeed.scrollHeight;
    });
  } else if (!state.mockMode) {
    elFeed.scrollTop = prevScrollTop;
  } else {
    elFeed.scrollTop = 0;
  }
}

async function pollState(forceRender = false, { refreshQuota = false } = {}) {
  if (state.polling || state.mockMode) return;
  state.polling = true;
  try {
    const args = {
      thread: state.selectedThread || "",
      limit: 15,
    };
    if (refreshQuota) args.refresh_quota = true;
    const res = await app.callServerTool({
      name: "codex_live_state",
      arguments: args,
    });
    if (res?.structuredContent) {
      state.snapshot = res.structuredContent;
      if (!state.selectedThread && state.snapshot.selected_thread) {
        state.selectedThread = state.snapshot.selected_thread;
      }
      render(forceRender);
      scheduleNextPoll();
    }
  } catch {
    scheduleNextPoll();
  } finally {
    state.polling = false;
  }
}

function scheduleNextPoll() {
  clearTimeout(pollTimer);
  if (!state.autoPoll || state.mockMode) return;
  const hasRunning = Number(state.snapshot?.running_count || 0) > 0;
  pollTimer = setTimeout(() => pollState(false), hasRunning ? 2000 : 8000);
}

// Event bindings
elThreadTrigger.addEventListener("click", (ev) => {
  ev.stopPropagation();
  togglePopover("thread");
});

elNewThreadBtn.addEventListener("click", (ev) => {
  ev.stopPropagation();
  togglePopover("new");
});

elConfigTrigger.addEventListener("click", (ev) => {
  ev.stopPropagation();
  togglePopover("config");
});

elComposerInput.addEventListener("input", () => {
  autoSizeComposer();
  renderComposer(state.snapshot);
});

elComposerInput.addEventListener("keydown", (ev) => {
  if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
    ev.preventDefault();
    sendDirectPrompt();
  }
});

elComposerSandbox.addEventListener("click", () => {
  const ctx = resolveComposerContext(state.snapshot);
  if (!ctx.in_workspace) return;
  const cur = state.sandboxOverride === "read-only" ? "read-only" : "workspace-write";
  state.sandboxOverride = cur === "workspace-write" ? "read-only" : "workspace-write";
  if (state.draftChannel) state.draftChannel.sandbox = state.sandboxOverride;
  renderComposer(state.snapshot);
});

elComposerSend.addEventListener("click", () => {
  sendDirectPrompt();
});

elLangBtn.addEventListener("click", () => {
  state.lang = state.lang === "zh" ? "en" : "zh";
  state.langManual = true;
  state.lastSignature = "";
  if (state.openPopover === "thread") renderThreadPopover();
  if (state.openPopover === "new") renderNewThreadPopover();
  if (state.openPopover === "config") renderConfigPopover();
  render(true, { preserveScroll: true });
});

document.addEventListener("click", (ev) => {
  if (!state.openPopover) return;
  if (
    elThreadPopover.contains(ev.target) ||
    elNewThreadPopover.contains(ev.target) ||
    elConfigPopover.contains(ev.target)
  )
    return;
  closePopovers();
});

document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && state.openPopover) closePopovers();
});

window.addEventListener("resize", closePopovers);

elModeAll.addEventListener("click", () => {
  state.viewMode = "all";
  render(true);
});

elModeLatest.addEventListener("click", () => {
  state.viewMode = "latest";
  render(true);
});

elAutoBtn.addEventListener("click", () => {
  const L = t();
  state.autoPoll = !state.autoPoll;
  elAutoBtn.classList.toggle("active", state.autoPoll);
  if (state.autoPoll) {
    pollState(false);
    showToast(L.autoOn);
  } else {
    clearTimeout(pollTimer);
    showToast(L.autoOff);
  }
});

elRefreshBtn.addEventListener("click", () => {
  const L = t();
  elRefreshBtn.classList.remove("spinning");
  void elRefreshBtn.offsetWidth;
  elRefreshBtn.classList.add("spinning");
  pollState(true, { refreshQuota: true });
  showToast(L.refreshed);
});

// Register MCP App handlers BEFORE connect()
app.ontoolinput = ({ arguments: args }) => {
  if (args?.thread) state.selectedThread = String(args.thread);
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    state.snapshot = result.structuredContent;
    if (!state.selectedThread && state.snapshot.selected_thread) {
      state.selectedThread = state.snapshot.selected_thread;
    }
    render(true);
    pollState(true);
  } else {
    pollState(true);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx?.locale && !state.langManual) {
    state.lang = detectDefaultLang(ctx.locale);
    state.lastSignature = "";
    render(true, { preserveScroll: true });
  }
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  // Optional standalone preview hook (for automated screenshot generation)
  if (window.__CODEX_LIVE_MOCK_SNAPSHOT__) {
    state.mockMode = true;
    const mock = window.__CODEX_LIVE_MOCK_SNAPSHOT__;
    if (mock.theme) document.documentElement.dataset.theme = mock.theme;
    if (mock.lang) {
      state.lang = mock.lang;
      state.langManual = true;
    }
    state.hostCaps = mock.hostCaps || { message: true, updateModelContext: true };
    state.snapshot = mock.snapshot;
    state.selectedThread = mock.snapshot?.selected_thread || "";
    if (Array.isArray(mock.expandGroups)) {
      for (const k of mock.expandGroups) state.expandedGroups.add(k);
    }
    render(true);
    return;
  }

  await app.connect();
  state.hostCaps = app.getHostCapabilities() || {};
  const ctx = app.getHostContext();
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx?.locale && !state.langManual) {
    state.lang = detectDefaultLang(ctx.locale);
  }
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  if (!state.snapshot) {
    await pollState(true);
  }
}

init().catch((err) => {
  elQuotaStrip.textContent = t().initFailed(err?.message || err);
});
