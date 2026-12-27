import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import {
  DatabaseSync, CODEX_HOME, CONFIG as CODEX_CONFIG_PATH, EFFORTS, defaults as readCodexConfig,
  createDispatcher, dataDir, readRegisteredWorkspaces, workspaceFor, pathKey, requestCancellation,
  isPidAlive, resolveCodexBinary,
} from "../bridge/runtime.mjs";

const { values } = parseArgs({ options: { "data-dir": { type: "string" } } });
const APP_URI = "ui://codex-live/app.html";
const DATA_DIR = dataDir(values["data-dir"]);
const DB_PATH = path.join(DATA_DIR, "bridge.db");
const CODEX_MODELS_CACHE_PATH = path.join(CODEX_HOME, "models_cache.json");
const CODEX_SESSIONS_DIR = path.join(CODEX_HOME, "sessions");
const APP_HTML_PATH = path.resolve(
  process.env.CODEX_LIVE_APP_HTML || path.join(import.meta.dirname, "dist", "app.html")
);
const FALLBACK_EFFORTS = EFFORTS;
const ALL_VALID_EFFORTS = new Set(EFFORTS);

// Lightweight mtime+size caches to prevent CPU burn during 2s live polling
const jobLogCache = new Map();
const rolloutTokenCache = new Map();
const rolloutTimelineCache = new Map();
let recentRolloutListCache = { ts: 0, files: [] };
let modelsFileCache = { mtimeMs: -1, activeModel: "", data: [] };
const liveQuotaCache = { ts: 0, failTs: 0, raw: null, sampledAt: "", inflight: null };
const LIVE_QUOTA_TTL_MS = 45_000;
const LIVE_QUOTA_FAIL_BACKOFF_MS = 15_000;

function nowIso() {
  return new Date().toISOString();
}

function readAvailableModels(activeModel = "") {
  let mtimeMs = -1;
  if (fs.existsSync(CODEX_MODELS_CACHE_PATH)) {
    try {
      mtimeMs = fs.statSync(CODEX_MODELS_CACHE_PATH).mtimeMs;
    } catch {
      mtimeMs = -1;
    }
  }
  if (modelsFileCache.mtimeMs === mtimeMs && modelsFileCache.activeModel === activeModel) {
    return modelsFileCache.data;
  }
  const models = [];
  const seen = new Set();
  if (mtimeMs >= 0) {
    try {
      const parsed = JSON.parse(fs.readFileSync(CODEX_MODELS_CACHE_PATH, "utf8"));
      for (const m of parsed.models || []) {
        if (!m || !m.slug) continue;
        if (m.visibility !== "list" && m.slug !== activeModel) continue;
        if (seen.has(m.slug)) continue;
        seen.add(m.slug);
        const efforts = (m.supported_reasoning_levels || [])
          .map((x) => (typeof x === "string" ? x : x?.effort))
          .filter((e) => e && ALL_VALID_EFFORTS.has(e));
        models.push({
          slug: m.slug,
          display_name: m.display_name || m.slug,
          default_effort: m.default_reasoning_level || efforts[0] || "medium",
          efforts: efforts.length > 0 ? efforts : ["low", "medium", "high", "xhigh"],
        });
      }
    } catch {
      // ignore
    }
  }
  if (activeModel && !seen.has(activeModel)) {
    models.unshift({
      slug: activeModel,
      display_name: activeModel,
      default_effort: "medium",
      efforts: [...FALLBACK_EFFORTS],
    });
  }
  modelsFileCache = { mtimeMs, activeModel, data: models };
  return models;
}

function writeCodexConfig({ model = null, reasoning_effort = null } = {}) {
  const nextModel = model !== null && model !== undefined ? String(model).trim() : null;
  const nextEffort =
    reasoning_effort !== null && reasoning_effort !== undefined
      ? String(reasoning_effort).trim().toLowerCase()
      : null;

  if (nextModel !== null && !/^[a-zA-Z0-9._:-]+$/.test(nextModel)) {
    throw new Error(`Invalid model slug: ${nextModel}`);
  }
  if (nextEffort !== null && !ALL_VALID_EFFORTS.has(nextEffort)) {
    throw new Error(`Invalid reasoning_effort: ${nextEffort}`);
  }

  let raw = "";
  let eol = os.EOL;
  if (fs.existsSync(CODEX_CONFIG_PATH)) {
    raw = fs.readFileSync(CODEX_CONFIG_PATH, "utf8");
    eol = raw.includes("\r\n") ? "\r\n" : "\n";
  }

  const lines = raw ? raw.split(/\r?\n/) : [];
  let firstSectionIdx = lines.findIndex((l) => l.trim().startsWith("["));
  if (firstSectionIdx === -1) firstSectionIdx = lines.length;

  let foundModel = false;
  let foundEffort = false;
  for (let i = 0; i < firstSectionIdx; i++) {
    const trimmed = lines[i].trim();
    if (nextModel !== null && /^model\s*=/.test(trimmed)) {
      lines[i] = `model = "${nextModel}"`;
      foundModel = true;
    } else if (nextEffort !== null && /^model_reasoning_effort\s*=/.test(trimmed)) {
      lines[i] = `model_reasoning_effort = "${nextEffort}"`;
      foundEffort = true;
    }
  }

  const insertLines = [];
  if (nextModel !== null && !foundModel) insertLines.push(`model = "${nextModel}"`);
  if (nextEffort !== null && !foundEffort) insertLines.push(`model_reasoning_effort = "${nextEffort}"`);
  if (insertLines.length > 0) {
    lines.splice(firstSectionIdx, 0, ...insertLines);
  }

  fs.mkdirSync(path.dirname(CODEX_CONFIG_PATH), { recursive: true });
  const tmpPath = CODEX_CONFIG_PATH + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmpPath, lines.join(eol), { flag: "wx", mode: 0o600 });
    fs.renameSync(tmpPath, CODEX_CONFIG_PATH);
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }

  const updated = readCodexConfig();
  return {
    model: updated.model,
    reasoning_effort: updated.reasoning_effort,
    models: readAvailableModels(updated.model),
  };
}

function readTailUtf8(filePath, maxBytes = 96 * 1024) {
  let fd;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.size) return "";
    const readSize = Math.min(stat.size, maxBytes);
    const buf = Buffer.allocUnsafe(readSize);
    fd = fs.openSync(filePath, "r");
    fs.readSync(fd, buf, 0, readSize, stat.size - readSize);
    return buf.toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function listRecentRolloutFiles(maxFiles = 20) {
  const now = Date.now();
  if (now - recentRolloutListCache.ts < 2500 && recentRolloutListCache.files.length > 0) {
    return recentRolloutListCache.files.slice(0, maxFiles);
  }
  if (!fs.existsSync(CODEX_SESSIONS_DIR)) return [];
  const candidates = [];
  const scanCap = Math.max(160, maxFiles * 4);
  try {
    const years = fs
      .readdirSync(CODEX_SESSIONS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const y of years) {
      const yDir = path.join(CODEX_SESSIONS_DIR, y);
      const months = fs
        .readdirSync(yDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
        .reverse();
      for (const m of months) {
        const mDir = path.join(yDir, m);
        const days = fs
          .readdirSync(mDir, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort()
          .reverse();
        for (const day of days) {
          const dDir = path.join(mDir, day);
          const files = fs
            .readdirSync(dDir, { withFileTypes: true })
            .filter((f) => f.isFile() && f.name.endsWith(".jsonl"))
            .map((f) => {
              const full = path.join(dDir, f.name);
              let mtimeMs = 0;
              let size = 0;
              try {
                const st = fs.statSync(full);
                mtimeMs = st.mtimeMs;
                size = st.size;
              } catch {
                mtimeMs = 0;
                size = 0;
              }
              return { path: full, name: f.name, mtimeMs, size };
            });
          candidates.push(...files);
          if (candidates.length >= scanCap) break;
        }
        if (candidates.length >= scanCap) break;
      }
      if (candidates.length >= scanCap) break;
    }
  } catch {
    return [];
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  recentRolloutListCache = { ts: now, files: candidates.slice(0, 60) };
  return recentRolloutListCache.files.slice(0, maxFiles);
}

function parseLatestTokenEventFromRollout(filePath) {
  let st;
  try {
    st = fs.statSync(filePath);
  } catch {
    return null;
  }
  const cached = rolloutTokenCache.get(filePath);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.evt;
  }
  const tail = readTailUtf8(filePath, 128 * 1024);
  if (!tail) return null;
  const lines = tail.split(/\r?\n/);
  let found = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith("{") || !line.includes('"token_count"')) continue;
    try {
      const obj = JSON.parse(line);
      if (obj?.type === "event_msg" && obj?.payload?.type === "token_count") {
        found = {
          timestamp: obj.timestamp || "",
          info: obj.payload.info || null,
          rate_limits: obj.payload.rate_limits || null,
        };
        break;
      }
    } catch {
      // ignore truncated first line
    }
  }
  rolloutTokenCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, evt: found });
  if (rolloutTokenCache.size > 40) {
    const firstKey = rolloutTokenCache.keys().next().value;
    rolloutTokenCache.delete(firstKey);
  }
  return found;
}

function readRolloutEnrichment(codexThreadId) {
  if (!codexThreadId) return null;
  const files = listRecentRolloutFiles(40);
  const hit = files.find((f) => f.name.includes(codexThreadId));
  if (!hit) return null;

  let st;
  try {
    st = fs.statSync(hit.path);
  } catch {
    return null;
  }
  const cached = rolloutTimelineCache.get(hit.path);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.data;
  }

  const commentaryTimes = new Map();
  let lastTimestamp = "";
  let lastToolAction = "";
  let actionInfo = null;
  try {
    const raw = fs.readFileSync(hit.path, "utf8");
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) continue;
      // Fast pre-filter before JSON.parse
      const isMsg = trimmed.includes('"commentary"');
      const isTool = trimmed.includes('"custom_tool_call"') || trimmed.includes('"function_call"');
      if (!isMsg && !isTool) {
        const mTs = trimmed.match(/"timestamp"\s*:\s*"([^"]+)"/);
        if (mTs) lastTimestamp = mTs[1];
        continue;
      }
      let obj;
      try {
        obj = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (obj.timestamp) lastTimestamp = obj.timestamp;
      if (
        obj.type === "response_item" &&
        obj.payload?.type === "message" &&
        obj.payload?.phase === "commentary"
      ) {
        const txt = (obj.payload.content || [])
          .map((c) => (typeof c?.text === "string" ? c.text : ""))
          .join("")
          .trim();
        if (txt && obj.timestamp) {
          if (!commentaryTimes.has(txt)) commentaryTimes.set(txt, []);
          commentaryTimes.get(txt).push(obj.timestamp);
        }
      } else if (obj.type === "response_item" && ["custom_tool_call", "function_call"].includes(obj.payload?.type)) {
        const name = obj.payload.name || "";
        const inp = String(obj.payload.input ?? obj.payload.arguments ?? "");
        if ((inp.includes("monitor") || name.includes("monitor")) && inp.includes("yield_time_ms")) {
          const mYield = inp.match(/"yield_time_ms"\s*:\s*(\d+)/);
          const mins = mYield ? Math.round(Number(mYield[1]) / 60000) : 0;
          actionInfo = { kind: "monitor_wait", minutes: mins };
          lastToolAction = mins ? "Monitoring (~" + mins + " min)" : "Monitoring";
        } else if (name) {
          actionInfo = { kind: "tool", name };
          lastToolAction = "Running " + name;
        }
      }
    }
  } catch {
    return null;
  }

  const data = {
    commentaryTimes,
    lastTimestamp,
    lastToolAction,
    actionInfo,
    mtimeIso: new Date(st.mtimeMs).toISOString(),
  };
  rolloutTimelineCache.set(hit.path, { mtimeMs: st.mtimeMs, size: st.size, data });
  if (rolloutTimelineCache.size > 16) {
    const firstKey = rolloutTimelineCache.keys().next().value;
    rolloutTimelineCache.delete(firstKey);
  }
  return data;
}

function formatRateLimitBucket(b, nowMs = Date.now()) {
  if (!b) return null;
  const rawPct = typeof b.used_percent === "number" ? b.used_percent : typeof b.usedPercent === "number" ? b.usedPercent : null;
  if (rawPct === null) return null;
  const rawUsed = Math.max(0, Math.min(100, Math.round(rawPct * 10) / 10));
  const rawReset = b.resets_at ?? b.resetsAt ?? null;
  const resetsAt = rawReset ? Number(rawReset) : null;
  const resetElapsed = Boolean(resetsAt && resetsAt * 1000 <= nowMs);
  const used = resetElapsed ? 0 : rawUsed;
  const winMins = Number(b.window_minutes ?? b.windowDurationMins ?? 0);
  return {
    used_percent: used,
    remaining_percent: Math.max(0, Math.round((100 - used) * 10) / 10),
    last_sampled_used_percent: rawUsed,
    reset_elapsed: resetElapsed,
    window_minutes: winMins,
    resets_at: resetsAt,
  };
}

function queryAppServerRateLimits(timeoutMs = 4500) {
  return new Promise((resolve) => {
    let bin;
    try {
      bin = resolveCodexBinary();
    } catch {
      resolve(null);
      return;
    }
    let child;
    try {
      child = spawn(bin.command, [...bin.baseArgs, "app-server", "--listen", "stdio://"], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      resolve(null);
      return;
    }
    let settled = false;
    let buf = "";
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // ignore
      }
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    child.on("error", () => finish(null));
    child.on("close", () => finish(null));
    child.stderr.on("data", () => {});
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) continue;
        let msg;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (msg.id === 1 && msg.result) {
          try {
            child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }) + "\n");
            child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "account/rateLimits/read", params: {} }) + "\n");
          } catch {
            finish(null);
          }
        } else if (msg.id === 2) {
          const rl = msg.result?.rateLimits || msg.result?.rateLimitsByLimitId?.codex || null;
          finish(rl ? { rateLimits: rl, sampledAt: nowIso() } : null);
        }
      }
    });
    try {
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { clientInfo: { name: "codex-live", version: "1.0.0" }, capabilities: {} },
        }) + "\n"
      );
    } catch {
      finish(null);
    }
  });
}

async function fetchLiveQuota({ force = false, timeoutMs = 4500 } = {}) {
  if (process.env.CODEX_LIVE_DISABLE_LIVE_QUOTA === "1") return null;
  const now = Date.now();
  if (!force) {
    if (liveQuotaCache.raw && now - liveQuotaCache.ts < LIVE_QUOTA_TTL_MS) {
      return { rateLimits: liveQuotaCache.raw, sampledAt: liveQuotaCache.sampledAt };
    }
    if (liveQuotaCache.failTs && now - liveQuotaCache.failTs < LIVE_QUOTA_FAIL_BACKOFF_MS) {
      return liveQuotaCache.raw ? { rateLimits: liveQuotaCache.raw, sampledAt: liveQuotaCache.sampledAt } : null;
    }
  }
  if (liveQuotaCache.inflight) return liveQuotaCache.inflight;
  liveQuotaCache.inflight = queryAppServerRateLimits(timeoutMs).then((res) => {
    liveQuotaCache.inflight = null;
    if (res?.rateLimits) {
      liveQuotaCache.ts = Date.now();
      liveQuotaCache.failTs = 0;
      liveQuotaCache.raw = res.rateLimits;
      liveQuotaCache.sampledAt = res.sampledAt;
      return res;
    }
    liveQuotaCache.failTs = Date.now();
    return liveQuotaCache.raw ? { rateLimits: liveQuotaCache.raw, sampledAt: liveQuotaCache.sampledAt } : null;
  });
  return liveQuotaCache.inflight;
}

function mergeLiveQuota(rolloutQuota, liveEntry) {
  if (!liveEntry?.rateLimits) return rolloutQuota;
  const rl = liveEntry.rateLimits;
  const nowMs = Date.now();
  return {
    available: true,
    source: "live",
    plan_type: rl.planType || rl.plan_type || rolloutQuota?.plan_type || "",
    primary: formatRateLimitBucket(rl.primary, nowMs),
    secondary: formatRateLimitBucket(rl.secondary, nowMs),
    sampled_at: liveEntry.sampledAt || nowIso(),
    context: rolloutQuota?.context || null,
  };
}

function readCodexQuota(activeCodexThreadId = "") {
  const files = listRecentRolloutFiles(25);
  const nowMs = Date.now();
  let bestRateLimits = null;
  let bestSampledAt = "";
  let bestSampleMs = -1;
  let context = null;

  for (const f of files) {
    const evt = parseLatestTokenEventFromRollout(f.path);
    if (evt?.rate_limits) {
      const parsedMs = evt.timestamp ? Date.parse(evt.timestamp) : NaN;
      const sampleMs = Number.isNaN(parsedMs) ? f.mtimeMs || 0 : parsedMs;
      if (sampleMs > bestSampleMs) {
        bestSampleMs = sampleMs;
        bestRateLimits = evt.rate_limits;
        bestSampledAt = evt.timestamp || (f.mtimeMs ? new Date(f.mtimeMs).toISOString() : "");
      }
    }
    if (activeCodexThreadId && !context && f.name.includes(activeCodexThreadId) && evt?.info?.last_token_usage) {
      const used = Number(evt.info.last_token_usage.total_tokens || 0);
      const win = Number(evt.info.model_context_window || 0);
      if (win > 0) {
        context = {
          used_tokens: used,
          window_tokens: win,
          used_percent: Math.min(100, Math.round((used / win) * 1000) / 10),
        };
      }
    }
  }

  return {
    available: Boolean(bestRateLimits),
    source: bestRateLimits ? "rollout" : "",
    plan_type: bestRateLimits?.plan_type || "",
    primary: formatRateLimitBucket(bestRateLimits?.primary, nowMs),
    secondary: formatRateLimitBucket(bestRateLimits?.secondary, nowMs),
    sampled_at: bestSampledAt,
    context,
  };
}

function openReadOnlyDb() {
  if (!fs.existsSync(DB_PATH)) return null;
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout = 2000;");
  return db;
}

function unwrapShellCommand(raw) {
  if (!raw) return "";
  let s = String(raw).trim();
  s = s.replace(/^(?:["']?(?:[^"'\r\n]*[\\/])?(?:powershell|pwsh)(?:\.exe)?["']?\s+(?:-NoProfile\s+)?-Command|["']?(?:\/[\w./-]+\/)?(?:bash|zsh|sh)["']?\s+-l?c)\s+/i, "");
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s.replace(/\r\n/g, "\n").trim();
}

function cleanCommandLabel(raw) {
  const s = unwrapShellCommand(raw);
  if (!s) return "";
  const lines = s
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  if (lines.length === 0) return s.slice(0, 140);

  // Skip boilerplate preamble lines like Set-Location / cd / $py=... / $env:...=...
  const isBoilerplate = (line) =>
    /^(Set-Location|cd|sl|Push-Location|Pop-Location)\b/i.test(line) ||
    /^\$[a-zA-Z_][a-zA-Z0-9_:]*\s*=\s*["'A-Za-z0-9_./\\${}:-]+;?$/.test(line) ||
    /^export\s+[A-Za-z_][A-Za-z0-9_]*=/.test(line);

  let chosen = lines.find((l) => !isBoilerplate(l)) || lines[0];

  // If the first substantive line is a here-string opener, summarize the script target instead
  if (/^@['"]/.test(chosen)) {
    const runLine = lines.find((l) =>
      /(Set-Content|&\s+["']?\$py|python|run\()/i.test(l)
    );
    const tailRun = [...lines].reverse().find((l) => /(&\s+|python|pytest|node|npm)/i.test(l));
    chosen = tailRun || runLine || chosen;
  }

  chosen = chosen.replace(/\s+/g, " ").trim();
  return chosen.length > 130 ? `${chosen.slice(0, 130)}…` : chosen;
}

function tailText(text, maxChars = 3500) {
  if (!text) return "";
  const s = String(text);
  if (s.length <= maxChars) return s;
  return `…(omitted ${s.length - maxChars} characters)\n${s.slice(-maxChars)}`;
}

function extractOutputPreview(text, maxLines = 4) {
  if (!text) return "";
  const lines = String(text)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return "";
  return lines.slice(-maxLines).join("\n");
}

function isConfigWarningText(msg) {
  if (!msg) return false;
  return /ignoring \d+ unrecognized configuration setting/i.test(msg);
}

function isBenignStderrLine(line) {
  if (!line) return false;
  return (
    /ignoring \d+ unrecognized configuration setting/i.test(line) ||
    /codex_memories_write::.*Phase 2 no changes/i.test(line) ||
    /^Warning:\s+.*deprecated/i.test(line)
  );
}

function parseJobLog(logPath) {
  const emptyResult = {
    commentaries: [],
    final_messages: [],
    commands: [],
    commands_total: 0,
    failed_command_count: 0,
    file_change_count: 0,
    active_command: null,
    latest_output_preview: "",
    latest_output_command: "",
    warnings: [],
    errors: [],
    timeline: [],
    timeline_truncated: 0,
    event_count: 0,
    log_mtime: "",
  };
  if (!logPath || !fs.existsSync(logPath)) return emptyResult;

  let st;
  try {
    st = fs.statSync(logPath);
  } catch {
    return emptyResult;
  }

  const cached = jobLogCache.get(logPath);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.parsed;
  }

  const result = {
    commentaries: [],
    final_messages: [],
    commands: [],
    commands_total: 0,
    failed_command_count: 0,
    file_change_count: 0,
    active_command: null,
    latest_output_preview: "",
    latest_output_command: "",
    warnings: [],
    errors: [],
    timeline: [],
    timeline_truncated: 0,
    event_count: 0,
    log_mtime: new Date(st.mtimeMs).toISOString(),
  };

  let raw;
  try {
    raw = fs.readFileSync(logPath, "utf8");
  } catch {
    return result;
  }

  const lines = raw.split(/\r?\n/);
  const cmdMap = new Map();
  const cmdOrder = [];
  const fileChangeMap = new Map();
  const seenMsgIds = new Set();
  const seenErrorTexts = new Set();
  const rawTimeline = [];
  let stderrBuf = [];

  const flushStderr = () => {
    if (stderrBuf.length === 0) return;
    const errLines = [];
    for (const rawLine of stderrBuf) {
      const trimmedLine = rawLine.trim();
      if (!trimmedLine) continue;
      if (isBenignStderrLine(trimmedLine)) {
        result.warnings.push(trimmedLine);
      } else {
        errLines.push(rawLine);
      }
    }
    stderrBuf = [];
    const text = errLines.join("\n").trim();
    if (!text) return;
    result.errors.push(text);
    rawTimeline.push({
      kind: "error",
      id: `stderr_${result.event_count}_${rawTimeline.length}`,
      severity: "error",
      source: "stderr",
      message: tailText(text, 2000),
    });
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("[STDERR]")) {
      stderrBuf.push(trimmed.replace(/^\[STDERR\]\s?/, ""));
      continue;
    }

    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      if (stderrBuf.length > 0) {
        stderrBuf.push(trimmed);
      }
      continue;
    }
    flushStderr();
    result.event_count += 1;

    if (obj.type === "warning" || obj.item?.type === "warning") {
      const warning = obj.message || obj.item?.message;
      if (warning) result.warnings.push(String(warning));
      continue;
    }
    // Top-level turn.failed / error events
    if (obj.type === "turn.failed" && obj.error) {
      const msg = obj.error.message || JSON.stringify(obj.error);
      if (msg && !seenErrorTexts.has(msg)) {
        seenErrorTexts.add(msg);
        result.errors.push(msg);
        rawTimeline.push({
          kind: "error",
          id: `turn_err_${result.event_count}`,
          severity: "error",
          source: "turn.failed",
          message: tailText(msg, 2000),
        });
      }
      continue;
    }
    if (obj.type === "error" && obj.message) {
      const msg = String(obj.message);
      if (msg && !seenErrorTexts.has(msg)) {
        seenErrorTexts.add(msg);
        result.errors.push(msg);
        rawTimeline.push({
          kind: "error",
          id: `err_${result.event_count}`,
          severity: "error",
          source: "event",
          message: tailText(msg, 2000),
        });
      }
      continue;
    }

    const item = obj.item;
    if (!item || typeof item !== "object") continue;

    if (item.type === "agent_message" && obj.type === "item.completed") {
      const id = item.id || `msg_${result.event_count}`;
      if (seenMsgIds.has(id)) continue;
      seenMsgIds.add(id);
      const text = typeof item.text === "string" ? item.text.trim() : "";
      if (!text) continue;
      const phase = item.phase || "final";
      if (phase === "commentary") {
        const entry = { id, phase, text, timestamp: "" };
        result.commentaries.push(entry);
        rawTimeline.push({ kind: "commentary", id, text, timestamp: "" });
      } else {
        result.final_messages.push({ id, phase, text });
      }
      continue;
    }

    if (item.type === "command_execution") {
      const id = item.id || `cmd_${result.event_count}`;
      if (!cmdMap.has(id)) {
        cmdOrder.push(id);
        const fullCmd = typeof item.command === "string" ? unwrapShellCommand(item.command) : "";
        const entry = {
          kind: "command",
          id,
          label: cleanCommandLabel(item.command),
          command: tailText(fullCmd, 3500),
          status: item.status || (obj.type === "item.started" ? "in_progress" : "completed"),
          exit_code: item.exit_code ?? null,
          output: tailText(item.aggregated_output || "", 3500),
        };
        cmdMap.set(id, entry);
        rawTimeline.push(entry);
      } else {
        const entry = cmdMap.get(id);
        if (item.command) {
          entry.command = tailText(unwrapShellCommand(item.command), 3500);
          entry.label = cleanCommandLabel(item.command);
        }
        if (item.status) entry.status = item.status;
        if (obj.type === "item.completed" && entry.status === "in_progress") {
          entry.status = item.exit_code === 0 ? "completed" : "failed";
        }
        if (item.exit_code !== undefined && item.exit_code !== null) {
          entry.exit_code = item.exit_code;
          if (item.exit_code !== 0 && entry.status === "completed") {
            entry.status = "failed";
          }
        }
        if (item.aggregated_output) {
          entry.output = tailText(item.aggregated_output, 3500);
        }
      }
      continue;
    }

    if (item.type === "file_change") {
      const id = item.id || `fc_${result.event_count}`;
      const changes = Array.isArray(item.changes)
        ? item.changes
            .filter((c) => c && c.path)
            .map((c) => ({ path: String(c.path), kind: String(c.kind || "update") }))
        : [];
      if (!fileChangeMap.has(id)) {
        const entry = {
          kind: "file_change",
          id,
          status: item.status || (obj.type === "item.started" ? "in_progress" : "completed"),
          changes,
        };
        fileChangeMap.set(id, entry);
        rawTimeline.push(entry);
      } else {
        const entry = fileChangeMap.get(id);
        if (item.status) entry.status = item.status;
        if (changes.length > 0) entry.changes = changes;
      }
      continue;
    }

    if (item.type === "error" && obj.type === "item.completed") {
      const msg = String(item.message || "").trim();
      if (!msg) continue;
      if (seenErrorTexts.has(msg)) continue;
      seenErrorTexts.add(msg);
      const isWarn = item.severity === "warning" || isConfigWarningText(msg);
      if (isWarn) {
        result.warnings.push(msg);
      } else {
        result.errors.push(msg);
        rawTimeline.push({
          kind: "error",
          id: item.id || `item_err_${result.event_count}`,
          severity: "error",
          source: "item.error",
          message: tailText(msg, 2000),
        });
      }
    }
  }
  flushStderr();

  const allCmds = cmdOrder.map((id) => cmdMap.get(id));
  result.commands_total = allCmds.length;
  result.failed_command_count = allCmds.filter(
    (c) => c.status === "failed" || (c.exit_code !== null && c.exit_code !== 0)
  ).length;
  result.file_change_count = Array.from(fileChangeMap.values()).reduce(
    (acc, fc) => acc + (fc.changes?.length || 0),
    0
  );
  result.commands = allCmds.slice(-50);

  const runningCmd = [...allCmds].reverse().find((c) => c.status === "in_progress");
  result.active_command = runningCmd ? runningCmd.label : null;

  const lastWithOut = [...allCmds].reverse().find((c) => c.output && c.output.trim().length > 0);
  if (lastWithOut) {
    result.latest_output_preview = extractOutputPreview(lastWithOut.output, 4);
    result.latest_output_command = lastWithOut.label;
  }

  // Keep full commentaries, errors, file_changes, failed/running commands, and recent 60 normal commands
  if (rawTimeline.length <= 140) {
    result.timeline = rawTimeline;
  } else {
    const keepNormalCmdIds = new Set(
      allCmds
        .filter((c) => c.status === "completed" && (c.exit_code === 0 || c.exit_code === null))
        .slice(-60)
        .map((c) => c.id)
    );
    const filtered = rawTimeline.filter((ev) => {
      if (ev.kind !== "command") return true;
      if (ev.status === "in_progress" || ev.status === "failed" || (ev.exit_code !== null && ev.exit_code !== 0)) {
        return true;
      }
      return keepNormalCmdIds.has(ev.id);
    });
    result.timeline = filtered;
    result.timeline_truncated = rawTimeline.length - filtered.length;
  }

  jobLogCache.set(logPath, { mtimeMs: st.mtimeMs, size: st.size, parsed: result });
  if (jobLogCache.size > 64) {
    const firstKey = jobLogCache.keys().next().value;
    jobLogCache.delete(firstKey);
  }
  return result;
}

function readBridgeSnapshot({ thread = "", job_id = "", limit = 15, compact = false } = {}) {
  const roots = readRegisteredWorkspaces(DATA_DIR);
  const setup_info = {
    registered_workspaces_count: roots.length,
    workspaces: roots.map(({ workspace_name, root_path, source }) => ({ workspace_name, root_path, source })),
    codex_config_exists: fs.existsSync(CODEX_CONFIG_PATH),
    data_dir: DATA_DIR,
  };
  function workspaceFields(row) {
    const ws = workspaceFor(row.cwd, roots);
    const inside = Boolean(row.in_workspace ?? ws);
    return { in_workspace: inside, workspace_name: inside ? row.workspace_name || ws?.workspace_name || "" : "" };
  }
  const cfg = readCodexConfig();
  const codexConfig = {
    model: cfg.model,
    reasoning_effort: cfg.reasoning_effort,
    models: readAvailableModels(cfg.model),
  };
  const db = openReadOnlyDb();
  if (!db) {
    return {
      ok: true,
      setup_info,
      db_missing: true,
      data_dir: DATA_DIR,
      server_time: nowIso(),
      selected_thread: "",
      threads: [],
      jobs: [],
      running_count: 0,
      codex_config: codexConfig,
      quota: readCodexQuota(""),
    };
  }

  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='jobs'").get()) {
      return { ok:true, db_missing:true, setup_info, data_dir:DATA_DIR, server_time:nowIso(),
        selected_thread:"", threads:[], jobs:[], running_count:0, codex_config:codexConfig, quota:readCodexQuota("") };
    }
    const threadRows = db
      .prepare(
        `SELECT t.name, t.codex_thread_id, t.cwd, t.in_workspace, t.workspace_name, t.updated_at,
                (SELECT COUNT(*) FROM jobs j WHERE j.thread = t.name) AS job_count,
                (SELECT COUNT(*) FROM jobs j WHERE j.thread = t.name AND j.status = 'running') AS running_count,
                (SELECT MAX(j.updated_at) FROM jobs j WHERE j.thread = t.name) AS last_job_at
         FROM threads t
         ORDER BY COALESCE(last_job_at, t.updated_at) DESC`
      )
      .all();

    // Also include any thread names present in jobs that aren't in threads table
    const knownNames = new Set(threadRows.map((r) => r.name));
    const orphanThreads = db
      .prepare(
        `SELECT thread AS name,
                MAX(codex_thread_id) AS codex_thread_id,
                MAX(cwd) AS cwd,
                NULL AS workspace_name,
                MAX(updated_at) AS updated_at,
                COUNT(*) AS job_count,
                SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running_count,
                MAX(updated_at) AS last_job_at
         FROM jobs
         GROUP BY thread
         ORDER BY MAX(updated_at) DESC`
      )
      .all()
      .filter((r) => !knownNames.has(r.name));

    const threads = [...threadRows, ...orphanThreads].map((t) => ({
      name: t.name,
      codex_thread_id: t.codex_thread_id || "",
      cwd: t.cwd || "",
      ...workspaceFields(t),
      updated_at: t.last_job_at || t.updated_at || "",
      job_count: Number(t.job_count || 0),
      running_count: Number(t.running_count || 0),
    }));

    let selectedThread = thread || "";
    if (!selectedThread && job_id) {
      const hit = db.prepare(`SELECT thread FROM jobs WHERE job_id = ?`).get(job_id);
      if (hit?.thread) selectedThread = hit.thread;
    }
    if (!selectedThread && threads.length > 0) {
      const active = threads.find((t) => t.running_count > 0);
      selectedThread = (active || threads[0]).name;
    }

    const selected = threads.find(t => t.name === selectedThread);
    const safeLimit = Math.max(1, Math.min(Math.trunc(Number(limit)) || 15, 30));
    const jobRows = selectedThread
      ? db
          .prepare(
            `SELECT job_id, thread, codex_thread_id, cwd, sandbox, status, pid,
                    prompt, reply, error, log_path, usage_json, created_at, updated_at
             FROM jobs
             WHERE thread = ?
             ORDER BY created_at DESC
             LIMIT ?`
          )
          .all(selectedThread, safeLimit)
      : [];

    // Pre-fetch rollout enrichment for referenced codex thread IDs (cached by mtime+size)
    const rolloutCacheByThread = new Map();
    const getRolloutInfo = (tid) => {
      if (!tid) return null;
      if (!rolloutCacheByThread.has(tid)) {
        rolloutCacheByThread.set(tid, readRolloutEnrichment(tid));
      }
      return rolloutCacheByThread.get(tid);
    };

    // Return oldest -> newest for natural chat reading order
    const jobs = jobRows.reverse().map((j) => {
      const parsed = parseJobLog(j.log_path);
      const rolloutInfo = getRolloutInfo(j.codex_thread_id);
      const createdMs = j.created_at ? Date.parse(j.created_at) : 0;

      // Match exact commentary text to rollout timestamps (>= job created_at - 5s)
      const pickTimestamp = (text) => {
        if (!rolloutInfo?.commentaryTimes) return "";
        const list = rolloutInfo.commentaryTimes.get(text);
        if (!list || list.length === 0) return "";
        const match = list.find((ts) => {
          const ms = Date.parse(ts);
          return Number.isNaN(ms) || !createdMs || ms >= createdMs - 5000;
        });
        return match || list[list.length - 1] || "";
      };

      const commentaries = parsed.commentaries.map((c) => ({
        ...c,
        timestamp: c.timestamp || pickTimestamp(c.text),
      }));

      const timeline = parsed.timeline.map((ev) => {
        if (ev.kind === "commentary") {
          return { ...ev, timestamp: ev.timestamp || pickTimestamp(ev.text) };
        }
        if (compact && ev.kind === "command") {
          return {
            kind: ev.kind,
            id: ev.id,
            label: ev.label,
            status: ev.status,
            exit_code: ev.exit_code,
          };
        }
        return ev;
      });

      let usage = null;
      if (j.usage_json) {
        try {
          usage = JSON.parse(j.usage_json);
        } catch {
          usage = null;
        }
      }
      const dbReply = typeof j.reply === "string" ? j.reply.trim() : "";
      const logFinal =
        parsed.final_messages.length > 0
          ? parsed.final_messages.map((m) => m.text).join("\n\n")
          : "";
      const finalReply = dbReply || logFinal;

      const isRunning = j.status === "running";
      const pid = j.pid ? Number(j.pid) : null;
      const pidAlive = isRunning ? isPidAlive(pid) : null;

      // Determine most accurate last activity timestamp
      const tsCandidates = [j.updated_at, parsed.log_mtime];
      if (isRunning && rolloutInfo?.lastTimestamp) {
        tsCandidates.push(rolloutInfo.lastTimestamp);
      }
      let lastActivityAt = j.updated_at || j.created_at || "";
      let maxMs = lastActivityAt ? Date.parse(lastActivityAt) || 0 : 0;
      for (const cand of tsCandidates) {
        if (!cand) continue;
        const ms = Date.parse(cand);
        if (!Number.isNaN(ms) && ms > maxMs) {
          maxMs = ms;
          lastActivityAt = cand;
        }
      }

      return {
        job_id: j.job_id,
        thread: j.thread,
        codex_thread_id: j.codex_thread_id || "",
        cwd: j.cwd || "",
        ...workspaceFields(selected && pathKey(j.cwd) === pathKey(selected?.cwd) ? selected : j),
        sandbox: j.sandbox || "",
        status: j.status || "unknown",
        pid,
        pid_alive: pidAlive,
        created_at: j.created_at || "",
        updated_at: j.updated_at || "",
        last_activity_at: lastActivityAt,
        prompt: j.prompt || "",
        reply: finalReply,
        error: j.error || "",
        log_path: j.log_path || "",
        usage,
        commentaries,
        timeline,
        timeline_truncated: parsed.timeline_truncated || 0,
        commands_total: parsed.commands_total ?? parsed.commands.length,
        failed_command_count: parsed.failed_command_count || 0,
        file_change_count: parsed.file_change_count || 0,
        active_command: isRunning ? parsed.active_command : null,
        rollout_action_info: isRunning ? rolloutInfo?.actionInfo ?? null : null,
        rollout_action: isRunning ? rolloutInfo?.lastToolAction || "" : "",
        latest_output_preview: parsed.latest_output_preview || "",
        latest_output_command: parsed.latest_output_command || "",
        log_errors: parsed.errors,
        log_warnings: parsed.warnings,
      };
    });

    const runningCount = threads.reduce((acc, t) => acc + t.running_count, 0);
    const activeCodexThreadId =
      selected?.codex_thread_id ||
      (jobs.length > 0 ? jobs[jobs.length - 1].codex_thread_id : "");

    return {
      ok: true,
      setup_info,
      db_missing: false,
      data_dir: DATA_DIR,
      server_time: nowIso(),
      selected_thread: selectedThread,
      focus_job_id: job_id || "",
      threads,
      jobs,
      running_count: runningCount,
      codex_config: codexConfig,
      quota: readCodexQuota(activeCodexThreadId),
    };
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

let writer;
function dispatcher() {
  return writer ??= createDispatcher(DATA_DIR);
}

function sendJob(args) {
  const { started, effective, thread } = dispatcher().dispatch(args, { fromViewer: true });
  const { jobId, wsInfo, effectiveSandbox } = started;
  return { ok: true, job_id: jobId, thread, status: "running", ...wsInfo, sandbox: effectiveSandbox, ...effective };
}

async function cancelRecordedJob(id) {
  if (!fs.existsSync(DB_PATH)) throw new Error("Bridge database not found.");
  const { db, activeJobs } = dispatcher();
  return requestCancellation(db, DATA_DIR, id, activeJobs.get(id)?.child);
}

const TOOLS = [
  {
    name: "open_codex_live",
    title: "Codex Live",
    description:
      "Open the reply-first Codex Live side pane to watch Codex bridge replies, live commentary, and thread history across all conversations without locking Codex Desktop threads.",
    inputSchema: {
      type: "object",
      properties: {
        thread: {
          type: "string",
          description: "Optional bridge thread name (e.g. 'backend'). Defaults to active or latest thread.",
        },
        job_id: {
          type: "string",
          description: "Optional job ID to focus.",
        },
      },
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Codex Live", hideFloatingComposer: true },
          { type: "global", title: "Codex Live" },
        ],
      },
    },
  },
  {
    name: "codex_live_state",
    title: "Fetch Codex Live State",
    description: "App-only read-only state poll for Codex Live side pane.",
    inputSchema: {
      type: "object",
      properties: {
        thread: { type: "string" },
        job_id: { type: "string" },
        limit: { type: "integer" },
        refresh_quota: { type: "boolean" },
      },
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  {
    name: "codex_live_send",
    description: "Send a message to a channel or start a new workspace or read-only scratch session.",
    inputSchema: {
      type: "object", required: ["prompt"], additionalProperties: false,
      properties: {
        prompt: { type: "string", minLength: 1 },
        thread: { type: "string", default: "default" },
        new_session: { type: "boolean", default: false },
        in_workspace: { type: "boolean" },
        cwd: { type: "string" },
        sandbox: { type: "string", enum: ["workspace-write", "read-only"] },
        model: { type: "string" },
        reasoning_effort: { type: "string", enum: EFFORTS },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "codex_live_cancel_job",
    description: "Cancel a running bridge job by its job ID.",
    inputSchema: {
      type: "object", required: ["job_id"], additionalProperties: false,
      properties: { job_id: { type: "string", minLength: 1 } },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "codex_live_set_config",
    title: "Update Codex Model & Reasoning Effort",
    description: "App-only tool to update default Codex model and model_reasoning_effort in ~/.codex/config.toml.",
    inputSchema: {
      type: "object",
      properties: {
        model: { type: "string" },
        reasoning_effort: { type: "string" },
      },
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
];

function sendJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function readAppHtml() {
  if (!fs.existsSync(APP_HTML_PATH)) {
    throw new Error(`UI bundle not found at ${APP_HTML_PATH}`);
  }
  return fs.readFileSync(APP_HTML_PATH, "utf8");
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;
  const hasId = id !== undefined && id !== null;

  try {
    if (method === "initialize") {
      const requested = params?.protocolVersion || "2025-03-26";
      if (hasId) {
        sendJson({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: requested,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
            },
            serverInfo: { name: "codex-live", version: "1.1.0" },
          },
        });
      }
      return;
    }

    if (method === "notifications/initialized" || method === "notifications/cancelled") return;

    if (method === "ping") {
      if (hasId) sendJson({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      if (hasId) sendJson({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }

    if (method === "resources/list") {
      if (hasId) {
        sendJson({
          jsonrpc: "2.0",
          id,
          result: {
            resources: [
              {
                uri: APP_URI,
                name: "Codex Live",
                description: "Reply-first side pane for viewing Codex bridge replies and live commentary.",
                mimeType: "text/html;profile=mcp-app",
                _meta: { ui: { prefersBorder: false } },
              },
            ],
          },
        });
      }
      return;
    }

    if (method === "resources/read") {
      const uri = params?.uri;
      if (uri !== APP_URI) {
        if (hasId) {
          sendJson({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown resource URI: ${uri}` },
          });
        }
        return;
      }
      const html = readAppHtml();
      if (hasId) {
        sendJson({
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri: APP_URI,
                mimeType: "text/html;profile=mcp-app",
                text: html,
                _meta: { ui: { prefersBorder: false } },
              },
            ],
          },
        });
      }
      return;
    }

    if (method === "prompts/list") {
      if (hasId) sendJson({ jsonrpc: "2.0", id, result: { prompts: [] } });
      return;
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};

      if (toolName === "open_codex_live") {
        // Keep initial structuredContent ultra compact so trajectory step stays tiny;
        // the app fetches full timeline outputs via codex_live_state immediately after open.
        const snapshot = readBridgeSnapshot({
          thread: toolArgs.thread || "",
          job_id: toolArgs.job_id || "",
          limit: 6,
          compact: true,
        });
        const latest = snapshot.jobs[snapshot.jobs.length - 1];
        const summary = latest
          ? `Codex Live opened on thread '${snapshot.selected_thread}' (${snapshot.jobs.length} recent turns; latest ${latest.job_id} is ${latest.status}).`
          : `Codex Live opened (${snapshot.threads.length} threads available).`;
        if (hasId) {
          sendJson({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: summary }],
              structuredContent: snapshot,
              isError: false,
            },
          });
        }
        return;
      }

      if (toolName === "codex_live_state") {
        const snapshot = readBridgeSnapshot({
          thread: toolArgs.thread || "",
          job_id: toolArgs.job_id || "",
          limit: toolArgs.limit || 15,
        });
        const forceQuota = Boolean(toolArgs.refresh_quota);
        const now = Date.now();
        let liveEntry = null;
        if (forceQuota) {
          liveEntry = await fetchLiveQuota({ force: true, timeoutMs: 5000 });
        } else if (!liveQuotaCache.raw && !liveQuotaCache.failTs) {
          liveEntry = await fetchLiveQuota({ force: false, timeoutMs: 2800 });
        } else {
          if (liveQuotaCache.raw) {
            liveEntry = { rateLimits: liveQuotaCache.raw, sampledAt: liveQuotaCache.sampledAt };
          }
          if (now - liveQuotaCache.ts >= LIVE_QUOTA_TTL_MS && now - liveQuotaCache.failTs >= LIVE_QUOTA_FAIL_BACKOFF_MS) {
            fetchLiveQuota({ force: false, timeoutMs: 4500 }).catch(() => {});
          }
        }
        if (liveEntry) {
          snapshot.quota = mergeLiveQuota(snapshot.quota, liveEntry);
        }
        if (hasId) {
          sendJson({
            jsonrpc: "2.0",
            id,
            result: {
              content: [
                {
                  type: "text",
                  text: `Loaded ${snapshot.jobs.length} jobs for thread '${snapshot.selected_thread}'.`,
                },
              ],
              structuredContent: snapshot,
              isError: false,
            },
          });
        }
        return;
      }

      if (toolName === "codex_live_send") {
        const result = sendJob(toolArgs);
        if (hasId) sendJson({ jsonrpc: "2.0", id, result: {
          structuredContent: result, isError: false,
          content: [{ type: "text", text: "Started Codex job " + result.job_id + " on " + result.thread + "." }],
        }});
        return;
      }

      if (toolName === "codex_live_cancel_job") {
        const result = await cancelRecordedJob(toolArgs.job_id);
        if (hasId) sendJson({ jsonrpc: "2.0", id, result: {
          structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }], isError: false,
        }});
        return;
      }

      if (toolName === "codex_live_set_config") {
        const updated = writeCodexConfig({
          model: toolArgs.model ?? null,
          reasoning_effort: toolArgs.reasoning_effort ?? null,
        });
        if (hasId) {
          sendJson({
            jsonrpc: "2.0",
            id,
            result: {
              content: [
                {
                  type: "text",
                  text: `Updated Codex config: model=${updated.model}, reasoning_effort=${updated.reasoning_effort}`,
                },
              ],
              structuredContent: { ok: true, codex_config: updated },
              isError: false,
            },
          });
        }
        return;
      }

      if (hasId) {
        sendJson({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: `Unknown tool: ${toolName}` }],
            isError: true,
          },
        });
      }
      return;
    }

    if (hasId) {
      sendJson({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (hasId && method === "tools/call") {
      sendJson({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: err.message }] } });
      return;
    }
    if (hasId) {
      sendJson({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err?.message || "Internal error" },
      });
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`[codex-live] Malformed JSON line: ${err.message}\n`);
    return;
  }
  handleMessage(parsed).catch((err) => {
    process.stderr.write(`[codex-live] Unhandled error: ${err.stack || err.message}\n`);
  });
});

process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
