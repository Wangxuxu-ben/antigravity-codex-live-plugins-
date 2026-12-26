// Shared by the stdio servers and doctor. Importing this module never opens bridge.db.
import { setTimeout as delay } from "node:timers/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import readline from "node:readline";
import { execFileSync, spawnSync } from "node:child_process";

// Early Node 22 and 23 builds require the SQLite startup flag. Keep the
// standard MCP entry points usable with plain "node server.mjs".
const sqlite = await import("node:sqlite").catch(err => {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (((major === 22 && minor >= 5 && minor < 13) || (major === 23 && minor < 4))
      && !process.execArgv.includes("--experimental-sqlite")) {
    const run = spawnSync(process.execPath, ["--experimental-sqlite", ...process.argv.slice(1)], { stdio: "inherit" });
    if (run.error) throw run.error;
    process.exit(run.status ?? 1);
  }
  throw err;
});
export const { DatabaseSync } = sqlite;

const env = process.env;
const windows = process.platform === "win32";
export const CODEX_HOME = path.resolve(env.CODEX_HOME || path.join(os.homedir(), ".codex"));
export const CODEX_STATE_DB = path.join(CODEX_HOME, "state_5.sqlite");
export const CONFIG = path.join(CODEX_HOME, "config.toml");
export const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];

export function dataDir(arg) {
  return path.resolve(arg || env.CODEX_BRIDGE_DATA_DIR || path.join(os.homedir(), ".codex-live", "data"));
}

export function normalizePath(p) {
  if (!p) return "";
  return path.resolve(String(p).replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, ""));
}

export function pathKey(p) {
  const value = normalizePath(p);
  return windows ? value.toLowerCase() : value;
}

export function pathsEqualOrInside(child, root) {
  if (!child || !root) return false;
  const rel = path.relative(pathKey(root), pathKey(child));
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

// Resolve existing ancestors too, so a new subdirectory below a symlink cannot escape.
export function physicalPath(p) {
  let parent = normalizePath(p);
  const suffix = [];
  while (parent) {
    try {
      return path.join(fs.realpathSync.native(parent), ...suffix);
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
      if (parent === path.dirname(parent)) return normalizePath(p);
      suffix.unshift(path.basename(parent));
      parent = path.dirname(parent);
    }
  }
  return "";
}

export function readRegisteredWorkspaces(dir = dataDir()) {
  const roots = new Map();
  function add(entries, source) {
    if (!Array.isArray(entries)) throw new Error("Expected a workspace array in " + source);
    for (const item of entries) {
      const p = typeof item === "string" ? item : item?.path;
      if (typeof p !== "string" || !p.trim()) continue;
      const root = normalizePath(p);
      const key = pathKey(root);
      if (!roots.has(key)) roots.set(key, {
        project_id: item?.id ?? null,
        workspace_name: String(item?.name || path.basename(root) || root),
        root_path: root, source,
      });
    }
  }
  const raw = env.CODEX_BRIDGE_WORKSPACES?.trim();
  if (raw) add(raw.startsWith("[") ? JSON.parse(raw) : raw.split(path.delimiter).map(s => s.trim()), "env");
  const file = env.CODEX_BRIDGE_WORKSPACES_FILE || [
    path.join(dir, "workspaces.json"), path.resolve(import.meta.dirname, "..", "workspaces.json")
  ].find(p => fs.existsSync(p));
  if (file && fs.existsSync(file)) {
    const obj = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    add(obj.workspaces ?? obj, "workspaces.json");
  }
  if (fs.existsSync(CODEX_STATE_DB)) {
    const db = new DatabaseSync(CODEX_STATE_DB, { readOnly: true });
    try {
      db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=2000");
      if (db.prepare("SELECT count(*) n FROM sqlite_master WHERE name IN ('projects','project_roots')").get().n === 2) {
        add(db.prepare("SELECT p.id, p.name, r.path FROM projects p JOIN project_roots r ON p.id=r.project_id").all(), "desktop");
      }
    } finally { db.close(); }
  }
  return [...roots.values()];
}

export function workspaceFor(cwd, roots) {
  if (!cwd) return null;
  return roots.filter(w => pathsEqualOrInside(cwd, w.root_path))
    .sort((a,b) => b.root_path.length - a.root_path.length)[0] ?? null;
}

// Only scalar settings are needed. Profile and project sections do not set global defaults.
function settings() {
  const result = {};
  if (!fs.existsSync(CONFIG)) return result;
  let top = true;
  for (const line of fs.readFileSync(CONFIG, "utf8").split(/\r?\n/)) {
    if (line.trimStart().startsWith("[")) top = false;
    const m = line.trim().match(/^(model|model_reasoning_effort|CODEX_CLI_PATH)\s*=\s*("[^"]*"|'[^']*')\s*(?:#.*)?$/);
    if (!m || (!top && m[1] !== "CODEX_CLI_PATH")) continue;
    const value = m[2];
    try { result[m[1]] = value.startsWith('"') ? JSON.parse(value) : value.slice(1,-1); }
    catch { result[m[1]] = value.slice(1,-1); }
  }
  return result;
}

export function defaults() {
  const cfg = settings();
  return { model: cfg.model || "", reasoning_effort: cfg.model_reasoning_effort || "" };
}

function* binaries() {
  yield env.CODEX_CLI_PATH;
  yield settings().CODEX_CLI_PATH;
  for (const dir of (env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    for (const name of windows ? ["codex.exe", "codex.cmd", "codex"] : ["codex", "codex.exe"])
      yield path.join(dir.replace(/^"|"$/g, ""), name);
  }
  if (!windows) {
    yield* ["/Applications/Codex.app/Contents/Resources/codex", "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex", path.join(os.homedir(), ".local/bin/codex")];
  } else {
    const apps = path.join(env.ProgramFiles || "C:\\Program Files", "WindowsApps");
    try {
      for (const dir of fs.readdirSync(apps).sort().reverse())
        if (dir.startsWith("OpenAI.Codex_")) yield path.join(apps, dir, "app/resources/codex.exe");
    } catch { /* WindowsApps may be inaccessible. */ }
    yield path.join(env.APPDATA || path.join(os.homedir(), "AppData/Roaming"), "npm", npmEntry);
  }
}
const npmEntry = "node_modules/@openai/codex/bin/codex.js";
export function resolveCodexBinary() {
  for (const item of binaries()) {
    if (!item) continue;
    let p = path.resolve(item);
    try {
      if (!fs.statSync(p).isFile()) continue;
      if (windows && /\.cmd$/i.test(p)) p = path.join(path.dirname(p), npmEntry);
      if (/\.[cm]?js$/i.test(p)) {
        if (fs.statSync(p).isFile()) return { command: process.execPath, baseArgs: [p] };
        continue;
      }
      if (windows && !/\.exe$/i.test(p)) continue;
      fs.accessSync(p, fs.constants.X_OK);
      return { command: p, baseArgs: [] };
    } catch { /* Try the next installed CLI. */ }
  }
  throw new Error("Codex CLI not found. Run npm install -g @openai/codex or set CODEX_CLI_PATH to the executable.");
}

export function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid > 0x7fffffff) return false;
  try { process.kill(pid, 0); return true; }
  catch (err) { return err.code === "EPERM"; }
}

// A stale running row alone cannot authorize signalling a reused PID.
// Match the unique -o argument generated by the bridge, never a caller-supplied PID.
function ownsOutput(row, dir) {
  if (!/^job_\d+_[a-f0-9]+$/.test(row.job_id)) return false;
  const out = path.join(dir, "jobs", row.job_id + ".last.txt");
  if (out !== row.out_path) return false;
  const opts = { encoding: "utf8", windowsHide: true, timeout: 4000, stdio: ["ignore","pipe","ignore"] };
  const pid = String(row.pid);
  if (process.platform === "linux") {
    const args = fs.readFileSync("/proc/" + pid + "/cmdline", "utf8").split("\0");
    return args.includes("exec") && args.includes("-o") && args[args.indexOf("-o") + 1] === out;
  }
  const cmd = windows
    ? execFileSync(path.join(env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
        ["-NoProfile", "-NonInteractive", "-Command",
         "[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter 'ProcessId=" + pid + "').CommandLine"], opts)
    : execFileSync("/bin/ps", ["-ww", "-p", pid, "-o", "command="], opts);
  const line = cmd.replaceAll('"', "");
  return line.includes(" exec ") && line.includes(" -o " + out + " ");
}

// Prefer the owning bridge's child handle. Older/orphaned jobs use verified argv.
// Never hold a SQLite transaction across an await.
export async function requestCancellation(db, dir, id, child) {
  if (typeof id !== "string" || !id.trim()) throw new Error("job_id is required.");
  if (!child && db.prepare("PRAGMA table_info(jobs)").all().some(c => c.name === "cancel_requested")) {
    const read = db.prepare("SELECT status, pid, cancel_requested FROM jobs WHERE job_id=?");
    const row = read.get(id);
    if (row?.status === "running" && row.pid !== process.ppid && isPidAlive(row.pid)) {
      db.prepare("UPDATE jobs SET cancel_requested=1 WHERE job_id=? AND status='running'").run(id);
      for (let i=0; i<12; i++) {
        await delay(50);
        const current = read.get(id);
        if (current?.status === "cancelled")
          return { ok:true, job_id:id, killed:current.cancel_requested === 2, status:"cancelled" };
        if (current?.status !== "running") break;
      }
    }
  }
  return cancelJob(db, dir, id, child);
}

export function cancelJob(db, dir, id, child) {
  if (typeof id !== "string" || !id.trim()) throw new Error("job_id is required.");
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT * FROM jobs WHERE job_id=?").get(id);
    if (!row) throw new Error("Job not found: " + id);
    if (row.status !== "running") throw new Error("Job is not running: " + id);
    let killed = false;
    if (isPidAlive(row.pid) && row.pid !== process.pid && row.pid !== process.ppid) {
      try {
        if (child?.pid === row.pid) killed = child.kill("SIGTERM");
        else if (ownsOutput(row, dir)) killed = process.kill(row.pid, "SIGTERM");
      } catch (err) {
        if (err.code !== "ESRCH" && isPidAlive(row.pid)) throw new Error("Cannot verify or stop Codex process: " + err.message);
      }
    }
    db.prepare("UPDATE jobs SET status='cancelled', updated_at=? WHERE job_id=? AND status='running'")
      .run(new Date().toISOString(), id);
    if (killed && row.cancel_requested === 1)
      db.prepare("UPDATE jobs SET cancel_requested=2 WHERE job_id=?").run(id);
    db.exec("COMMIT");
    return { ok: true, job_id: id, killed, status: "cancelled" };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function formatCommand(cmd) {
  if (Array.isArray(cmd)) return cmd.join(" ");
  return String(cmd || "");
}

const FINDING_SIGNAL_RE =
  /问题|异常|报错|错误|警告|失败|冲突|偏差|不一致|注意|风险|边界|限制|漏|坑|修正|修复|回退|卡|阻塞|超时|未通过|不匹配|差异|发现|警惕|待核|矛盾|隐患|缺|越界|溢出|bug|error|warn|fail|issue|mismatch|caveat|conflict|unexpected|wrong|broken|fix|limit|risk|anomal/i;

const HARMLESS_PROBE_CMD_RE = /\b(Select-String|rg|grep|findstr|Get-Process|Test-Path)\b/i;

export function filterCommentaryByDetail(items, detailLevel) {
  if (detailLevel === "full") {
    return { kept: items, skipped_progress_count: 0 };
  }
  const kept = [];
  let skipped = 0;
  for (const item of items) {
    const text = typeof item === "string" ? item : item?.text || "";
    if (FINDING_SIGNAL_RE.test(text)) {
      kept.push(item);
    } else {
      skipped += 1;
    }
  }
  return { kept, skipped_progress_count: skipped };
}

export function filterCommandIssuesByDetail(issues, detailLevel) {
  if (detailLevel === "full") {
    return { kept: issues, omitted_count: 0 };
  }
  const realIssues = issues.filter((ci) => !(ci.exit_code === 1 && HARMLESS_PROBE_CMD_RE.test(ci.command || "")));
  const kept = realIssues.slice(-3).map((ci) => ({
    command: String(ci.command || "").slice(0, 180),
    exit_code: ci.exit_code,
    status: ci.status,
    output_excerpt: String(ci.output_excerpt || "").slice(-320),
  }));
  return { kept, omitted_count: Math.max(0, issues.length - kept.length) };
}

export function effectiveSettings(model, effort) {
  const cfg = defaults();
  return { effective_model: model || cfg.model || null, effective_reasoning_effort: effort || cfg.reasoning_effort || null };
}

function ensureSchema(db) {
  db.exec("PRAGMA busy_timeout = 5000;");
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;

        CREATE TABLE IF NOT EXISTS threads (
          name TEXT PRIMARY KEY,
          codex_thread_id TEXT,
          cwd TEXT,
          in_workspace INTEGER NOT NULL DEFAULT 0,
          workspace_name TEXT,
          visible_in_desktop INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          thread TEXT NOT NULL,
          sender TEXT NOT NULL,
          recipient TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT,
          content TEXT NOT NULL,
          codex_thread_id TEXT,
          read_by_antigravity INTEGER NOT NULL DEFAULT 0,
          read_by_codex INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread, id);

        CREATE TABLE IF NOT EXISTS jobs (
          job_id TEXT PRIMARY KEY,
          thread TEXT NOT NULL,
          codex_thread_id TEXT,
          cwd TEXT NOT NULL,
          sandbox TEXT NOT NULL,
          status TEXT NOT NULL,
          pid INTEGER,
          cancel_requested INTEGER NOT NULL DEFAULT 0,
          prompt TEXT NOT NULL,
          reply TEXT,
          details_json TEXT,
          error TEXT,
          log_path TEXT,
          out_path TEXT,
          usage_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      db.exec("BEGIN IMMEDIATE");
      const tCols = new Set(db.prepare("PRAGMA table_info(threads)").all().map((c) => c.name));
      if (!tCols.has("in_workspace")) db.exec("ALTER TABLE threads ADD COLUMN in_workspace INTEGER NOT NULL DEFAULT 0;");
      if (!tCols.has("workspace_name")) db.exec("ALTER TABLE threads ADD COLUMN workspace_name TEXT;");
      if (!tCols.has("visible_in_desktop")) db.exec("ALTER TABLE threads ADD COLUMN visible_in_desktop INTEGER NOT NULL DEFAULT 0;");

      const jCols = new Set(db.prepare("PRAGMA table_info(jobs)").all().map((c) => c.name));
      if (!jCols.has("cancel_requested")) db.exec("ALTER TABLE jobs ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0;");
      if (!jCols.has("details_json")) db.exec("ALTER TABLE jobs ADD COLUMN details_json TEXT;");
      db.exec("CREATE INDEX IF NOT EXISTS idx_cancel_requests ON jobs(job_id) WHERE status='running' AND cancel_requested=1; COMMIT");
      break;
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch { /* No transaction started. */ }
      if (attempt === 14 || err.errcode !== 5) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

// Created eagerly by the bridge, lazily on the first viewer write.
export function createDispatcher(DATA_DIR) {
  const registered = () => readRegisteredWorkspaces(DATA_DIR);
  const workspaceHelp = "Open the folder in Codex Desktop or register it in workspaces.json or CODEX_BRIDGE_WORKSPACES.";

  const JOBS_DIR = path.join(DATA_DIR, "jobs");
  const TRANSCRIPTS_DIR = path.join(DATA_DIR, "transcripts");
  const DB_PATH = path.join(DATA_DIR, "bridge.db");
  const NON_WORKSPACE_DIR = path.resolve(process.env.CODEX_BRIDGE_NON_WORKSPACE_DIR || path.join(DATA_DIR, "scratch-non-workspace"));

  fs.mkdirSync(JOBS_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(TRANSCRIPTS_DIR, { recursive: true, mode: 0o700 });


  // SQLite setup (busy_timeout FIRST, plus retry loop for simultaneous cold-start from Antigravity & Codex)
  const db = new DatabaseSync(DB_PATH);
  try { ensureSchema(db); } catch (err) { db.close(); throw err; }

  const activeJobs = new Map();
  const pendingCancels = db.prepare("SELECT job_id FROM jobs WHERE status='running' AND cancel_requested=1");
  setInterval(() => {
    if (!activeJobs.size) return;
    try {
      for (const { job_id } of pendingCancels.all()) {
        const job = activeJobs.get(job_id);
        if (job) cancelJob(db, DATA_DIR, job_id, job.child);
      }
    } catch (err) { console.error("Cancellation check:", err.message); }
  }, 200).unref();

  function nowIso() {
    return new Date().toISOString();
  }

  function classifyWorkspace(cwd, roots = registered()) {
    const norm = normalizePath(cwd);
    const ws = workspaceFor(norm, roots);
    return { in_workspace: !!ws, workspace_name: ws?.workspace_name ?? null,
      workspace_root: ws?.root_path ?? null, cwd: norm };
  }

  function lookupCodexThreadMeta(codexThreadId) {
    if (!codexThreadId || !fs.existsSync(CODEX_STATE_DB)) return null;
    let cdb;
    try {
      cdb = new DatabaseSync(CODEX_STATE_DB, { readOnly: true });
      cdb.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=2000;");
      const row = cdb
        .prepare("SELECT id, source, cwd, title, rollout_path, archived, updated_at FROM threads WHERE id = ?")
        .get(codexThreadId);
      if (!row) return null;
      const ws = classifyWorkspace(row.cwd);
      return {
        codex_thread_id: row.id,
        source: row.source,
        visible_in_desktop: row.source === "vscode",
        title: row.title || "",
        rollout_path: row.rollout_path || null,
        archived: Boolean(row.archived),
        updated_at: row.updated_at,
        ...ws,
      };
    } catch {
      return null;
    } finally {
      try {
        cdb?.close();
      } catch {
        // ignore
      }
    }
  }

  function safeThreadFile(threadName) {
    const cleaned = String(threadName || "default").replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, "_").slice(0, 64);
    return cleaned || "default";
  }

  function appendTranscript(thread, { id, sender, recipient, kind, title, content, codexThreadId, createdAt, wsInfo }) {
    try {
      const filePath = path.join(TRANSCRIPTS_DIR, `${safeThreadFile(thread)}.md`);
      const wsTag = wsInfo
        ? wsInfo.in_workspace
          ? `workspace: ${wsInfo.workspace_name} (${wsInfo.cwd})`
          : `non-workspace (${wsInfo.cwd})`
        : null;
      const header = [
        `\n---`,
        `### #${id} | ${createdAt} | ${sender} -> ${recipient} [${kind}]${title ? ` | ${title}` : ""}`,
        codexThreadId || wsTag
          ? `> ${[codexThreadId ? `codex_thread_id: \`${codexThreadId}\`` : null, wsTag].filter(Boolean).join(" | ")}`
          : null,
        ``,
        content,
        ``,
      ]
        .filter((line) => line !== null)
        .join("\n");
      fs.appendFileSync(filePath, header, { encoding: "utf8", mode: 0o600 });
    } catch (err) {
      process.stderr.write(`[agy-codex-bridge] Failed to append transcript: ${err.message}\n`);
    }
  }

  function upsertThread(name, { codexThreadId = null, resetSession = false, cwd = null, inWorkspace = null, workspaceName = null, visibleInDesktop = null } = {}) {
    const existing = db.prepare("SELECT * FROM threads WHERE name = ?").get(name);
    const ts = nowIso();
    const ws = cwd && inWorkspace === null ? classifyWorkspace(cwd) : null;
    const finalInWs = inWorkspace !== null ? (inWorkspace ? 1 : 0) : ws ? (ws.in_workspace ? 1 : 0) : existing ? existing.in_workspace : 0;
    const finalWsName = !finalInWs ? null : workspaceName !== null ? workspaceName : ws ? ws.workspace_name : existing ? existing.workspace_name : null;
    const finalCwd = cwd ? normalizePath(cwd) : existing ? existing.cwd : NON_WORKSPACE_DIR;
    const finalVis =
      visibleInDesktop !== null ? (visibleInDesktop ? 1 : 0) : existing ? existing.visible_in_desktop : 0;

    if (!existing) {
      db.prepare(
        "INSERT INTO threads (name, codex_thread_id, cwd, in_workspace, workspace_name, visible_in_desktop, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).run(name, codexThreadId, finalCwd, finalInWs, finalWsName, finalVis, ts);
    } else {
      db.prepare(
        `UPDATE threads
         SET codex_thread_id = CASE WHEN ? THEN NULL ELSE COALESCE(?, codex_thread_id) END,
             cwd = ?,
             in_workspace = ?,
             workspace_name = ?,
             visible_in_desktop = ?,
             updated_at = ?
         WHERE name = ?`
      ).run(Number(resetSession), codexThreadId, finalCwd, finalInWs, finalWsName, finalVis, ts, name);
    }
  }

  function insertMailboxMessage({
    thread = "default",
    sender,
    recipient,
    kind = "chat",
    title = null,
    content,
    codexThreadId = null,
    cwd = null,
    readByAntigravity = null,
    readByCodex = null,
  }) {
    const ts = nowIso();
    const existing = db.prepare("SELECT * FROM threads WHERE name = ?").get(thread);
    const effectiveCwd = cwd || existing?.cwd || NON_WORKSPACE_DIR;
    const wsInfo = classifyWorkspace(effectiveCwd);
    upsertThread(thread, {
      codexThreadId,
      cwd: effectiveCwd,
      inWorkspace: wsInfo.in_workspace,
      workspaceName: wsInfo.workspace_name,
    });
    const rAgy = readByAntigravity !== null ? (readByAntigravity ? 1 : 0) : sender === "antigravity" ? 1 : 0;
    const rCdx = readByCodex !== null ? (readByCodex ? 1 : 0) : sender === "codex" ? 1 : 0;
    const res = db
      .prepare(
        `INSERT INTO messages (thread, sender, recipient, kind, title, content, codex_thread_id, read_by_antigravity, read_by_codex, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(thread, sender, recipient, kind, title, content, codexThreadId, rAgy, rCdx, ts);
    const id = Number(res.lastInsertRowid);
    appendTranscript(thread, { id, sender, recipient, kind, title, content, codexThreadId, createdAt: ts, wsInfo });
    return { id, createdAt: ts, wsInfo };
  }

  // Lossless parser for codex exec --json output: preserves EVERY commentary, final answer, file change, command failure, and warning
  function parseCodexJsonl(rawText) {
    let threadId = null;
    const finalMessages = [];
    const commentaryMessages = [];
    const filesChanged = [];
    const commandIssues = [];
    let totalCommands = 0;
    const warnings = [];
    const errors = [];
    let usage = null;
    let lastEventType = null;

    for (const line of rawText.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) continue;
      try {
        const evt = JSON.parse(trimmed);
        lastEventType = evt.type || lastEventType;
        if (evt.type === "thread.started" && evt.thread_id) {
          threadId = evt.thread_id;
        } else if (evt.type === "item.completed" && evt.item) {
          const it = evt.item;
          if (it.type === "agent_message" && typeof it.text === "string") {
            if (it.phase === "commentary") {
              commentaryMessages.push(it.text);
            } else {
              finalMessages.push(it.text);
            }
          } else if (it.type === "file_change") {
            if (Array.isArray(it.changes)) {
              for (const c of it.changes) filesChanged.push({ path: c.path || String(c), change_type: c.kind || "modified" });
            } else if (it.changes && typeof it.changes === "object") {
              for (const [p, info] of Object.entries(it.changes)) {
                filesChanged.push({ path: p, change_type: info?.type || "modified" });
              }
            }
          } else if (it.type === "command_execution") {
            totalCommands += 1;
            const exitCode = it.exit_code;
            const failed = (typeof exitCode === "number" && exitCode !== 0) || it.status === "failed";
            if (failed) {
              commandIssues.push({
                command: formatCommand(it.command).slice(0, 400),
                exit_code: exitCode,
                status: it.status || "failed",
                output_excerpt: String(it.aggregated_output || "").trim().slice(-1500),
              });
            }
          } else if (it.type === "error") {
            const msg = it.message || JSON.stringify(it);
            if (it.severity === "warning") {
              warnings.push(msg);
            } else {
              errors.push(msg);
            }
          }
        } else if (evt.type === "turn.completed" && evt.usage) {
          usage = evt.usage;
        } else if (evt.type === "turn.failed" && evt.error) {
          errors.push(evt.error.message || JSON.stringify(evt.error));
        } else if (evt.type === "error" && evt.message) {
          errors.push(evt.message);
        }
      } catch {
        // skip non-json lines
      }
    }

    const fullReply =
      finalMessages.length > 0
        ? finalMessages.join("\n\n")
        : commentaryMessages.length > 0
          ? commentaryMessages[commentaryMessages.length - 1]
          : "";

    return {
      threadId,
      reply: fullReply,
      commentaryMessages,
      filesChanged,
      totalCommands,
      commandIssues,
      warnings,
      errors,
      usage,
      lastEventType,
    };
  }

  function buildLosslessTranscriptContent({ ok, replyText, parsed, errText }) {
    const parts = [];
    if (!ok) {
      parts.push(`[FAILED] ${errText || "Unknown error"}`);
    }
    if (parsed.commentaryMessages.length > 0) {
      parts.push("#### Intermediate Commentary / Findings (Verbatim)");
      parsed.commentaryMessages.forEach((msg, i) => {
        parts.push(`[${i + 1}] ${msg}`);
      });
    }
    if (parsed.filesChanged.length > 0) {
      parts.push("#### Files Changed");
      for (const f of parsed.filesChanged) {
        parts.push(`- (${f.change_type}) \`${f.path}\``);
      }
    }
    if (parsed.commandIssues.length > 0) {
      parts.push("#### Command Failures / Non-zero Exits");
      for (const c of parsed.commandIssues) {
        parts.push(`- exit=${c.exit_code}: \`${c.command}\`\n\`\`\`\n${c.output_excerpt}\n\`\`\``);
      }
    }
    if (parsed.warnings.length > 0) {
      parts.push("#### Warnings");
      for (const w of parsed.warnings) parts.push(`- ${w}`);
    }
    if (replyText) {
      if (parts.length > 0) parts.push("#### Final Reply (Verbatim)");
      parts.push(replyText);
    }
    return parts.join("\n\n") || "(empty reply)";
  }

  // Serialize admission across MCP processes. No prompt is delivered before commit.
  function startCodexJob(options) {
    db.exec("BEGIN IMMEDIATE");
    let child;
    let started;
    try {
      const running = db.prepare("SELECT job_id, pid FROM jobs WHERE thread=? AND status='running'").all(options.thread);
      for (const row of running) {
        if (isPidAlive(row.pid)) {
          throw new Error("Thread '" + options.thread + "' already has a running job. Stop it or wait for completion before sending another message.");
        }
        db.prepare("UPDATE jobs SET status='interrupted', updated_at=? WHERE job_id=? AND status='running'")
          .run(nowIso(), row.job_id);
      }
      started = spawnJob(options, proc => { child = proc; });
      db.exec("COMMIT");
    } catch (err) {
      child?.kill();
      db.exec("ROLLBACK");
      throw err;
    }
    started.child.stdin.end(options.prompt, "utf8");
    return started;
  }

  function spawnJob({
    fromViewer,
    prompt,
    thread = "default",
    codexThreadId = null,
    newSession = false,
    inWorkspace = null,
    cwd = null,
    sandbox = null,
    model = null,
    reasoningEffort = null,
    logToMailbox = true,
    notifyMailboxOnComplete = false,
  }, onSpawn) {
    const existingThread = db.prepare("SELECT * FROM threads WHERE name = ?").get(thread);

    const bound = fromViewer && !newSession && existingThread;
    if (bound) {
      if (!bound.cwd || (cwd && pathKey(cwd) !== pathKey(bound.cwd)))
        throw new Error("Session cwd mismatch. " + workspaceHelp);
      if (inWorkspace !== null && inWorkspace !== Boolean(bound.in_workspace))
        throw new Error("Session workspace mismatch. " + workspaceHelp);
      cwd = bound.cwd;
      inWorkspace = Boolean(bound.in_workspace);
    } else if (fromViewer) {
      if (!cwd && inWorkspace === null) inWorkspace = false;
      if (inWorkspace === false && cwd && pathKey(cwd) !== pathKey(NON_WORKSPACE_DIR))
        throw new Error("Non-workspace channels use the isolated scratch directory. Omit cwd. " + workspaceHelp);
    }
    let resumeId = newSession ? null : codexThreadId || existingThread?.codex_thread_id || null;
    let visibleInDesktop = false;
    let resolvedCwd;
    if (resumeId) {
      const meta = lookupCodexThreadMeta(resumeId)
        || (existingThread?.codex_thread_id === resumeId ? existingThread : null);
      if (!meta?.cwd) throw new Error("Unknown session. Bind a known session or start a new one. " + workspaceHelp);
      visibleInDesktop = Boolean(meta.visible_in_desktop);
      resolvedCwd = normalizePath(meta.cwd);
      if (cwd && pathKey(cwd) !== pathKey(resolvedCwd))
        throw new Error("Session cwd mismatch. Choose another thread or new_session=true. " + workspaceHelp);
    } else {
      if (inWorkspace === null || (inWorkspace && !cwd))
        throw new Error("Specify in_workspace and supply cwd for a workspace session. " + workspaceHelp);
      resolvedCwd = normalizePath(cwd || NON_WORKSPACE_DIR);
    }

    const roots = registered();
    const physicalRoots = roots.map(w => ({ ...w, root_path: physicalPath(w.root_path) }));
    const ws = workspaceFor(resolvedCwd, roots);
    const real = workspaceFor(physicalPath(resolvedCwd), physicalRoots);
    if (!!ws !== !!real || (ws && pathKey(physicalPath(ws.root_path)) !== pathKey(real.root_path)))
      throw new Error("A symbolic link crosses a workspace boundary. Use the real path. " + workspaceHelp);
    if (inWorkspace !== null && inWorkspace !== !!ws)
      throw new Error("Requested in_workspace=" + inWorkspace + ", but cwd '" + resolvedCwd +
        (ws ? "' is inside registered workspace " + ws.workspace_name : "' is outside all registered workspaces") +
        ". " + workspaceHelp);
    if (fromViewer && !ws && sandbox === "workspace-write")
      throw new Error("Non-workspace channels only allow read-only sandbox.");
    if (bound && ws && bound.workspace_name && bound.workspace_name !== ws.workspace_name)
      throw new Error("The registered workspace has changed. Start a new session. " + workspaceHelp);
    const wsInfo = { cwd: resolvedCwd, in_workspace: !!ws, workspace_name: ws?.workspace_name ?? null };
    const effectiveSandbox =
      sandbox === "read-only" || sandbox === "workspace-write"
        ? sandbox
        : wsInfo.in_workspace
          ? "workspace-write"
          : "read-only";

    const bin = resolveCodexBinary();
    fs.mkdirSync(resolvedCwd, { recursive: true });
    const jobId = `job_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const logPath = path.join(JOBS_DIR, `${jobId}.jsonl`);
    const outPath = path.join(JOBS_DIR, `${jobId}.last.txt`);

    // Pre-create an empty Desktop-visible (source="vscode") thread via official codex app-server
    // without submitting a prompt (zero tokens), then run `codex exec resume <id> -`.
    // Gracefully falls back to headless `codex exec -` if app-server is unavailable or times out.
    if (!resumeId && process.env.CODEX_LIVE_DISABLE_DESKTOP_SESSION !== "1") {
      const desktopScript = path.join(import.meta.dirname, "desktop.mjs");
      if (fs.existsSync(desktopScript)) {
        const cleanName = "AG · " + thread.replace(/[\r\n\t]/g, " ").slice(0, 65) + " · " + new Date().toLocaleString("sv-SE");
        const init = spawnSync(
          process.execPath,
          [desktopScript, JSON.stringify({ ...bin, cwd: resolvedCwd, sandbox: effectiveSandbox, model, name: cleanName })],
          { windowsHide: true, timeout: 8000, encoding: "utf8" }
        );
        const candidateId = init.stdout?.trim();
        if (init.status === 0 && /^[a-f0-9-]{36}$/.test(candidateId || "")) {
          resumeId = candidateId;
          visibleInDesktop = true;
        }
      }
    }

    const codexArgs = [...bin.baseArgs, "exec"];
    if (resumeId) {
      codexArgs.push(
        "resume",
        "--skip-git-repo-check",
        "--json",
        "-o",
        outPath,
        "-c",
        `sandbox_mode="${effectiveSandbox}"`,
        "-c",
        `approval_policy="never"`
      );
      if (reasoningEffort) codexArgs.push("-c", `model_reasoning_effort="${reasoningEffort}"`);
      if (model) codexArgs.push("-m", model);
      codexArgs.push(resumeId, "-");
    } else {
      codexArgs.push(
        "--skip-git-repo-check",
        "--json",
        "-s",
        effectiveSandbox,
        "-C",
        resolvedCwd,
        "-o",
        outPath,
        "-c",
        `approval_policy="never"`
      );
      if (reasoningEffort) codexArgs.push("-c", `model_reasoning_effort="${reasoningEffort}"`);
      if (model) codexArgs.push("-m", model);
      codexArgs.push("-");
    }

    const ts = nowIso();
    upsertThread(thread, {
      codexThreadId: resumeId,
      resetSession: newSession && !resumeId,
      cwd: resolvedCwd,
      inWorkspace: wsInfo.in_workspace,
      workspaceName: wsInfo.workspace_name,
      visibleInDesktop,
    });

    if (logToMailbox) {
      insertMailboxMessage({
        thread,
        sender: "antigravity",
        recipient: "codex",
        kind: "chat",
        title: `direct:${jobId}`,
        content: prompt,
        codexThreadId: resumeId,
        cwd: resolvedCwd,
        readByAntigravity: true,
        readByCodex: true,
      });
    }

    const child = spawn(bin.command, codexArgs, {
      cwd: resolvedCwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    onSpawn(child);

    db.prepare(
      `INSERT INTO jobs (job_id, thread, codex_thread_id, cwd, sandbox, status, pid, prompt, log_path, out_path, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)`
    ).run(jobId, thread, resumeId, resolvedCwd, effectiveSandbox, child.pid || null, prompt, logPath, outPath, ts, ts);

    const logStream = fs.createWriteStream(logPath, { flags: "a", encoding: "utf8", mode: 0o600 });
    let stdoutBuf = "";
    let stderrBuf = "";
    let discoveredThreadId = resumeId;
    let notifyOnComplete = notifyMailboxOnComplete;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdin.on("error", err => { stderrBuf += err.message; });
    logStream.on("error", err => { stderrBuf += err.message; });
    // Frame stdout and stderr separately so interleaved, split chunks stay valid JSONL.
    const stdoutLines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    const stderrLines = readline.createInterface({ input: child.stderr, crlfDelay: Infinity });
    stdoutLines.on("line", (chunk) => {
      const s = chunk + "\n";
      stdoutBuf += s;
      logStream.write(s);
      if (!discoveredThreadId) {
        const m = s.match(/"thread_id"\s*:\s*"([^"]+)"/);
        if (m && m[1]) {
          discoveredThreadId = m[1];
          // Late stdout from a stopped job must not rebind a newly reused channel.
          const ts = nowIso();
          db.prepare("UPDATE jobs SET codex_thread_id=?, updated_at=? WHERE job_id=? AND status='running'")
            .run(discoveredThreadId, ts, jobId);
          db.prepare("UPDATE threads SET codex_thread_id=?, updated_at=? WHERE name=? AND EXISTS " +
            "(SELECT 1 FROM jobs WHERE job_id=? AND status='running')")
            .run(discoveredThreadId, ts, thread, jobId);
        }
      }
    });

    stderrLines.on("line", (chunk) => {
      const s = chunk + "\n";
      stderrBuf += s;
      logStream.write(`[STDERR] ${s}`);
    });

    const completionPromise = new Promise((resolve) => {
      const finalize = (code, spawnErr = null) => {
        logStream.end();
        activeJobs.delete(jobId);
        const current = db.prepare("SELECT status FROM jobs WHERE job_id=?").get(jobId);
        if (current?.status !== "running") return resolve(getJobSnapshot(jobId));

        const parsed = parseCodexJsonl(stdoutBuf);
        const finalThreadId = parsed.threadId || discoveredThreadId || resumeId || null;
        let replyText = parsed.reply;
        if (!replyText && fs.existsSync(outPath)) {
          try {
            replyText = fs.readFileSync(outPath, "utf8").trim();
          } catch {
            // ignore
          }
        }

        const ok = !spawnErr && code === 0 && parsed.errors.length === 0;
        const status = ok ? "completed" : "failed";
        const errText = spawnErr
          ? spawnErr.message
          : parsed.errors.length > 0
            ? parsed.errors.join("\n")
            : code !== 0
              ? `Codex exited with code ${code}. ${stderrBuf.slice(-800)}`
              : null;

        let rolloutPath = null;
        if (finalThreadId) {
          const meta = lookupCodexThreadMeta(finalThreadId);
          if (meta) {
            visibleInDesktop = meta.visible_in_desktop;
            rolloutPath = meta.rollout_path;
          }
          upsertThread(thread, {
            codexThreadId: finalThreadId,
            cwd: resolvedCwd,
            inWorkspace: wsInfo.in_workspace,
            workspaceName: wsInfo.workspace_name,
            visibleInDesktop,
          });
        }

        const details = {
          commentary_messages: parsed.commentaryMessages,
          files_changed: parsed.filesChanged,
          total_commands: parsed.totalCommands,
          command_issues: parsed.commandIssues,
          warnings: parsed.warnings,
          rollout_path: rolloutPath,
        };

        const saved = db.prepare(
          `UPDATE jobs SET codex_thread_id = ?, status = ?, reply = ?, details_json = ?, error = ?, usage_json = ?, updated_at = ? WHERE job_id = ? AND status = 'running'`
        ).run(
          finalThreadId,
          status,
          replyText || null,
          JSON.stringify(details),
          errText,
          parsed.usage ? JSON.stringify(parsed.usage) : null,
          nowIso(),
          jobId
        );

        if (!saved.changes) return resolve(getJobSnapshot(jobId));
        if (logToMailbox) {
          insertMailboxMessage({
            thread,
            sender: "codex",
            recipient: "antigravity",
            kind: ok ? "receipt" : "chat",
            title: `reply:${jobId} (${status})`,
            content: buildLosslessTranscriptContent({ ok, replyText, parsed, errText }),
            codexThreadId: finalThreadId,
            cwd: resolvedCwd,
            readByAntigravity: !notifyOnComplete,
            readByCodex: true,
          });
        }

        const comm = filterCommentaryByDetail(parsed.commentaryMessages, "findings");
        const cmds = filterCommandIssuesByDetail(parsed.commandIssues, "findings");
        resolve({
          job_id: jobId,
          status,
          thread,
          codex_thread_id: finalThreadId,
          in_workspace: wsInfo.in_workspace,
          workspace_name: wsInfo.workspace_name,
          cwd: resolvedCwd,
          visible_in_desktop: visibleInDesktop,
          sandbox: effectiveSandbox,
          reply: replyText,
          commentary_findings: comm.kept,
          commentary_skipped_progress: comm.skipped_progress_count,
          files_changed: parsed.filesChanged,
          total_commands: parsed.totalCommands,
          command_issues: cmds.kept,
          command_issues_omitted: cmds.omitted_count,
          warnings: parsed.warnings,
          error: errText,
          usage: parsed.usage,
          log_path: logPath,
          rollout_path: rolloutPath,
        });
      };

      let spawnError;
      child.once("error", err => { spawnError = err; });
      child.once("close", code => finalize(code, spawnError));
    });



    activeJobs.set(jobId, {
      child,
      completionPromise,
      setNotifyOnComplete(val) {
        notifyOnComplete = val;
      },
    });

    return { jobId, child, completionPromise, logPath, outPath, resumeId, wsInfo, visibleInDesktop, effectiveSandbox };
  }

  function getJobSnapshot(jobId) {
    const row = db.prepare("SELECT * FROM jobs WHERE job_id = ?").get(jobId);
    if (!row) return null;

    if (row.status === "running" && !activeJobs.has(jobId) && !isPidAlive(row.pid)) {
      let reply = row.reply || "";
      let status = "interrupted";
      if (row.out_path && fs.existsSync(row.out_path)) {
        reply = fs.readFileSync(row.out_path, "utf8").trim();
        if (reply) status = "completed";
      }
      const changed = db.prepare("UPDATE jobs SET status = ?, reply = ?, updated_at = ? WHERE job_id = ? AND status = 'running'").run(
        status,
        reply || null,
        nowIso(),
        jobId
      );
      if (!changed.changes) return getJobSnapshot(jobId);
      row.status = status;
      row.reply = reply || null;
    }

    let recentTail = "";
    if (row.status === "running" && row.log_path && fs.existsSync(row.log_path)) {
      try {
        recentTail = fs.readFileSync(row.log_path, "utf8").slice(-1500);
      } catch {
        // ignore
      }
    }

    const wsInfo = classifyWorkspace(row.cwd);
    const details = row.details_json ? JSON.parse(row.details_json) : {};
    const comm = filterCommentaryByDetail(details.commentary_messages || [], "findings");
    const cmds = filterCommandIssuesByDetail(details.command_issues || [], "findings");
    return {
      job_id: row.job_id,
      status: row.status,
      thread: row.thread,
      codex_thread_id: row.codex_thread_id,
      in_workspace: wsInfo.in_workspace,
      workspace_name: wsInfo.workspace_name,
      cwd: row.cwd,
      sandbox: row.sandbox,
      reply: row.reply,
      commentary_findings: comm.kept,
      commentary_skipped_progress: comm.skipped_progress_count,
      files_changed: details.files_changed || [],
      total_commands: details.total_commands || 0,
      command_issues: cmds.kept,
      command_issues_omitted: cmds.omitted_count,
      warnings: details.warnings || [],
      rollout_path: details.rollout_path || null,
      error: row.error,
      usage: row.usage_json ? JSON.parse(row.usage_json) : null,
      log_path: row.log_path,
      created_at: row.created_at,
      updated_at: row.updated_at,
      recent_log_tail: recentTail || undefined,
    };
  }


  function dispatch(params, { fromViewer = false } = {}) {
    const prompt = typeof params.prompt === "string" ? params.prompt.trim() : "";
    for (const key of ["thread", "model", "cwd"]) {
      if (params[key] !== undefined && typeof params[key] !== "string") throw new Error(key + " must be a string.");
    }
    if (params.new_session !== undefined && typeof params.new_session !== "boolean")
      throw new Error("new_session must be a boolean.");
    if (!prompt) throw new Error("prompt is required.");
    const thread = String(params.thread || "default").trim() || "default";
    const codexThreadId = !fromViewer && params.codex_thread_id ? String(params.codex_thread_id).trim() : null;
    const newSession = params.new_session === true;
    if (params.in_workspace !== undefined && typeof params.in_workspace !== "boolean")
      throw new Error("in_workspace must be a boolean.");
    const reasoningEffort = params.reasoning_effort ?? null;
    if (reasoningEffort !== null && !EFFORTS.includes(reasoningEffort)) throw new Error("Invalid reasoning_effort.");
    const inWorkspace = params.in_workspace === undefined ? null : Boolean(params.in_workspace);
    const cwd = params.cwd ? String(params.cwd) : null;
    const sandbox = params.sandbox ?? null;
    if (sandbox !== null && !["read-only", "workspace-write"].includes(sandbox))
      throw new Error("Invalid sandbox. Use read-only or workspace-write.");
    const mode = (fromViewer || params.mode === "async") ? "async" : "sync";
    const model = params.model ? String(params.model).trim() : null;
    const logToMailbox = fromViewer || params.log_to_mailbox !== false;

    const effective = effectiveSettings(model, reasoningEffort);
    const started = startCodexJob({
      fromViewer,
      prompt,
      thread,
      codexThreadId,
      newSession,
      inWorkspace,
      cwd,
      sandbox,
      model,
      reasoningEffort,
      logToMailbox,
      notifyMailboxOnComplete: mode === "async",
    });

    return { started, effective, thread, mode };
  }
  return {
    db, activeJobs, dispatch, getJobSnapshot, classifyWorkspace, lookupCodexThreadMeta,
    readRegisteredWorkspaces: registered, upsertThread, insertMailboxMessage, safeThreadFile, TRANSCRIPTS_DIR, NON_WORKSPACE_DIR,
  };
}
