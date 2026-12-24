import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { parseArgs } from "node:util";
import {
  DatabaseSync, CODEX_HOME, CODEX_STATE_DB, EFFORTS, dataDir, defaults, normalizePath, pathKey, physicalPath,
  readRegisteredWorkspaces as registry, workspaceFor, resolveCodexBinary, isPidAlive, cancelJob, requestCancellation,
} from "./runtime.mjs";

const { values } = parseArgs({ options: {
  role: { type: "string", default: "antigravity" },
  "data-dir": { type: "string" },
  "enable-mailbox": { type: "boolean", default: false },
}});
const ROLE = values.role;
if (!["antigravity", "codex"].includes(ROLE)) throw new Error("Expected --role antigravity or codex.");
const DATA_DIR = dataDir(values["data-dir"]);
const readRegisteredWorkspaces = () => registry(DATA_DIR);
const workspaceHelp = "Open the folder in Codex Desktop or register it in workspaces.json or CODEX_BRIDGE_WORKSPACES.";

const JOBS_DIR = path.join(DATA_DIR, "jobs");
const TRANSCRIPTS_DIR = path.join(DATA_DIR, "transcripts");
const DB_PATH = path.join(DATA_DIR, "bridge.db");
const NON_WORKSPACE_DIR = path.resolve(process.env.CODEX_BRIDGE_NON_WORKSPACE_DIR || path.join(DATA_DIR, "scratch-non-workspace"));

fs.mkdirSync(JOBS_DIR, { recursive: true, mode: 0o700 });
fs.mkdirSync(TRANSCRIPTS_DIR, { recursive: true, mode: 0o700 });


// SQLite setup (busy_timeout FIRST, plus retry loop for simultaneous cold-start from Antigravity & Codex)
const db = new DatabaseSync(DB_PATH);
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

function classifyWorkspace(cwd, roots = readRegisteredWorkspaces()) {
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

function readDesktopSessions(limit = 12) {
  const friendlyNames = new Map();
  const indexPath = path.join(CODEX_HOME, "session_index.jsonl");
  if (fs.existsSync(indexPath)) {
    try {
      for (const line of fs.readFileSync(indexPath, "utf8").split(/\r?\n/)) {
        if (!line.trim().startsWith("{")) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.id && obj.thread_name) friendlyNames.set(obj.id, obj.thread_name);
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }

  if (fs.existsSync(CODEX_STATE_DB)) {
    let cdb;
    try {
      cdb = new DatabaseSync(CODEX_STATE_DB, { readOnly: true });
      cdb.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=2000;");
      const rows = cdb
        .prepare(
          `SELECT id, source, cwd, title, rollout_path, updated_at
           FROM threads
           WHERE source = 'vscode' AND archived = 0
           ORDER BY updated_at DESC
           LIMIT ?`
        )
        .all(limit);
      const roots = readRegisteredWorkspaces();
      return rows.map((r) => {
        const ws = classifyWorkspace(r.cwd, roots);
        return {
          codex_thread_id: r.id,
          thread_name: friendlyNames.get(r.id) || String(r.title || "").replace(/\s+/g, " ").slice(0, 80),
          in_workspace: ws.in_workspace,
          workspace_name: ws.workspace_name,
          cwd: ws.cwd,
          visible_in_desktop: true,
          rollout_path: r.rollout_path || null,
          updated_at: r.updated_at,
        };
      });
    } catch {
      // ignore
    } finally {
      try {
        cdb?.close();
      } catch {
        // ignore
      }
    }
  }

  return [];
}

function extractTextFromContentArray(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part.text === "string") return part.text;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function formatCommand(cmd) {
  if (Array.isArray(cmd)) return cmd.join(" ");
  return String(cmd || "");
}

const FINDING_SIGNAL_RE =
  /问题|异常|报错|错误|警告|失败|冲突|偏差|不一致|注意|风险|边界|限制|漏|坑|修正|修复|回退|卡|阻塞|超时|未通过|不匹配|差异|发现|警惕|待核|矛盾|隐患|缺|越界|溢出|bug|error|warn|fail|issue|mismatch|caveat|conflict|unexpected|wrong|broken|fix|limit|risk|anomal/i;

const HARMLESS_PROBE_CMD_RE = /\b(Select-String|rg|grep|findstr|Get-Process|Test-Path)\b/i;

function filterCommentaryByDetail(items, detailLevel) {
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

function filterCommandIssuesByDetail(issues, detailLevel) {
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

function readCodexRolloutTurns(
  rolloutPath,
  { lastTurns = 1, detailLevel = "findings", includeCommentary = true, includeCommandIssues = true, maxChars = 24000 } = {}
) {
  if (!rolloutPath || !fs.existsSync(rolloutPath)) {
    throw new Error(`Rollout file not found: ${rolloutPath || "(empty)"}`);
  }

  const turns = [];
  let current = null;

  const ensureTurn = (turnId = null) => {
    if (!current) {
      current = {
        turn_index: turns.length + 1,
        turn_id: turnId,
        user_messages: [],
        commentary_messages: [],
        final_answers: [],
        files_changed: [],
        command_issues: [],
        total_commands: 0,
      };
      turns.push(current);
    }
    return current;
  };

  const rawLines = fs.readFileSync(rolloutPath, "utf8").split(/\r?\n/);
  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (obj.type === "event_msg" && obj.payload?.type === "task_started") {
      current = {
        turn_index: turns.length + 1,
        turn_id: obj.payload.turn_id || null,
        started_at: obj.timestamp || null,
        user_messages: [],
        commentary_messages: [],
        final_answers: [],
        files_changed: [],
        command_issues: [],
        total_commands: 0,
      };
      turns.push(current);
      continue;
    }

    if (obj.type === "event_msg" && obj.payload?.type === "item_completed") {
      const it = obj.payload.item || {};
      const t = ensureTurn(obj.payload.turn_id || null);

      if (it.type === "UserMessage") {
        const text = extractTextFromContentArray(it.content).trim();
        if (text) t.user_messages.push(text);
      } else if (it.type === "AgentMessage") {
        const text = extractTextFromContentArray(it.content).trim();
        if (!text) continue;
        if (it.phase === "final_answer") {
          t.final_answers.push(text);
        } else {
          t.commentary_messages.push({
            phase: it.phase || "commentary",
            timestamp: obj.timestamp || null,
            text,
          });
        }
      } else if (it.type === "FileChange" && it.changes && typeof it.changes === "object") {
        for (const [filePath, info] of Object.entries(it.changes)) {
          t.files_changed.push({
            path: filePath,
            change_type: info?.type || "modified",
          });
        }
      } else if (it.type === "CommandExecution") {
        t.total_commands += 1;
        const exitCode = it.exit_code;
        const status = it.status || "";
        const failed = (typeof exitCode === "number" && exitCode !== 0) || status === "failed";
        if (failed) {
          t.command_issues.push({
            command: formatCommand(it.command).slice(0, 400),
            exit_code: exitCode,
            status,
            output_excerpt: String(it.aggregated_output || "").trim().slice(-1200),
          });
        }
      }
      continue;
    }

    if (obj.type === "event_msg" && obj.payload?.type === "task_complete") {
      const t = ensureTurn(obj.payload.turn_id || null);
      t.completed_at = obj.timestamp || null;
      const lastMsg = typeof obj.payload.last_agent_message === "string" ? obj.payload.last_agent_message.trim() : "";
      if (lastMsg && !t.final_answers.includes(lastMsg)) {
        t.final_answers.push(lastMsg);
      }
    }
  }

  const sliced = turns.slice(-lastTurns).map((t) => {
    const comm = includeCommentary
      ? filterCommentaryByDetail(t.commentary_messages, detailLevel)
      : { kept: undefined, skipped_progress_count: t.commentary_messages.length };
    const cmds = includeCommandIssues
      ? filterCommandIssuesByDetail(t.command_issues, detailLevel)
      : { kept: undefined, omitted_count: t.command_issues.length };
    return {
      turn_index: t.turn_index,
      turn_id: t.turn_id,
      started_at: t.started_at || null,
      completed_at: t.completed_at || null,
      user_messages: t.user_messages,
      final_answers: t.final_answers,
      commentary_findings: comm.kept,
      commentary_skipped_progress: comm.skipped_progress_count,
      files_changed: t.files_changed,
      total_commands: t.total_commands,
      command_issues: cmds.kept,
      command_issues_omitted: cmds.omitted_count,
    };
  });

  // Respect generous maxChars while NEVER silently truncating final_answers first
  let serialized = JSON.stringify(sliced);
  let truncatedNote = null;
  if (serialized.length > maxChars) {
    // First trim verbose command output excerpts, then oldest commentary if still over cap
    for (const t of sliced) {
      if (Array.isArray(t.command_issues)) {
        for (const ci of t.command_issues) {
          if (ci.output_excerpt && ci.output_excerpt.length > 400) {
            ci.output_excerpt = ci.output_excerpt.slice(-400);
          }
        }
      }
    }
    serialized = JSON.stringify(sliced);
    if (serialized.length > maxChars) {
      truncatedNote = `Output exceeded ${maxChars} chars (${serialized.length} chars); inspect rollout_path directly or pass smaller last_turns / higher max_chars to read all intermediate items without loss.`;
    }
  }

  return {
    total_turns_in_thread: turns.length,
    returned_turns: sliced.length,
    rollout_path: rolloutPath,
    truncated_note: truncatedNote,
    turns: sliced,
  };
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

function startCodexJob({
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
}) {
  const existingThread = db.prepare("SELECT * FROM threads WHERE name = ?").get(thread);

  const resumeId = newSession ? null : codexThreadId || existingThread?.codex_thread_id || null;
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

  const roots = readRegisteredWorkspaces();
  const physicalRoots = roots.map(w => ({ ...w, root_path: physicalPath(w.root_path) }));
  const ws = workspaceFor(resolvedCwd, roots);
  const real = workspaceFor(physicalPath(resolvedCwd), physicalRoots);
  if (!!ws !== !!real || (ws && pathKey(physicalPath(ws.root_path)) !== pathKey(real.root_path)))
    throw new Error("A symbolic link crosses a workspace boundary. Use the real path. " + workspaceHelp);
  if (inWorkspace !== null && inWorkspace !== !!ws)
    throw new Error("Requested in_workspace=" + inWorkspace + ", but cwd '" + resolvedCwd +
      (ws ? "' is inside registered workspace " + ws.workspace_name : "' is outside all registered workspaces") +
      ". " + workspaceHelp);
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
    resetSession: newSession,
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

  const logStream = fs.createWriteStream(logPath, { flags: "a", encoding: "utf8", mode: 0o600 });
  const child = spawn(bin.command, codexArgs, {
    cwd: resolvedCwd,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  db.prepare(
    `INSERT INTO jobs (job_id, thread, codex_thread_id, cwd, sandbox, status, pid, prompt, log_path, out_path, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)`
  ).run(jobId, thread, resumeId, resolvedCwd, effectiveSandbox, child.pid || null, prompt, logPath, outPath, ts, ts);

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
        upsertThread(thread, {
          codexThreadId: discoveredThreadId,
          cwd: resolvedCwd,
          inWorkspace: wsInfo.in_workspace,
          workspaceName: wsInfo.workspace_name,
          visibleInDesktop,
        });
        db.prepare("UPDATE jobs SET codex_thread_id = ?, updated_at = ? WHERE job_id = ?").run(
          discoveredThreadId,
          nowIso(),
          jobId
        );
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

  child.stdin.end(prompt, "utf8");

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

// ---------- MCP Tool Definitions ----------

const MAILBOX_TOOLS = [
  {
    name: "mailbox_post",
    description:
      "Post a message, experiment handoff, receipt, or decision into the local Antigravity <-> Codex shared mailbox (SQLite + Markdown transcript). Include full verbatim findings, caveats, anomalies, and raw evidence paths — do NOT omit issues discovered during work.",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string", description: "Full message body in plain text or Markdown (preserve all issues, warnings, and evidence)." },
        thread: {
          type: "string",
          description: "Logical conversation channel name (e.g. 'backend', 'default'). Defaults to 'default'.",
        },
        to: {
          type: "string",
          enum: ["codex", "antigravity", "all"],
          description: "Recipient. Defaults to the opposite agent.",
        },
        kind: {
          type: "string",
          enum: ["chat", "handoff", "receipt", "decision"],
          description: "Message category. Defaults to 'chat'.",
        },
        title: { type: "string", description: "Optional short subject line." },
        cwd: {
          type: "string",
          description: "Optional working directory to record whether this thread is inside a workspace or outside workspaces.",
        },
        codex_thread_id: {
          type: "string",
          description: "Optional Codex session UUID to associate with this thread.",
        },
      },
      required: ["content"],
    },
  },
  {
    name: "mailbox_read",
    description:
      "Read full verbatim messages from the local shared mailbox between Antigravity and Codex. Defaults to unread messages for the current side and marks them read.",
    inputSchema: {
      type: "object",
      properties: {
        thread: { type: "string", description: "Optional thread name filter. Omit to read across all threads." },
        unread_only: { type: "boolean", description: "If true (default), return only unread messages for this side." },
        limit: { type: "integer", description: "Maximum messages to return (default 20, max 100)." },
        mark_read: { type: "boolean", description: "If true (default), mark returned messages as read." },
      },
    },
  },
  {
    name: "mailbox_threads",
    description:
      "List all local shared mailbox threads with workspace status (in_workspace / workspace_name / cwd), Desktop visibility, unread counts, and latest message preview.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

const DIRECT_CODEX_TOOLS = [
  {
    name: "codex_bind_session",
    description:
      "Bind a logical bridge channel name (e.g. 'backend', 'default') to an existing Codex Desktop session UUID (source='vscode'). Automatically inherits its exact cwd and workspace status (in_workspace / workspace_name) so replies appear directly inside Codex Desktop under the right workspace.",
    inputSchema: {
      type: "object",
      properties: {
        thread: { type: "string", description: "Logical bridge channel name (e.g. 'backend', 'default')." },
        codex_thread_id: { type: "string", description: "Existing Codex Desktop session UUID (from codex_sessions)." },
      },
      required: ["thread", "codex_thread_id"],
    },
  },
  {
    name: "codex_read_thread",
    description:
      "Read recent turns from any Codex session's official rollout JSONL (including Codex Desktop sessions). Defaults to detail_level='findings' (full verbatim final answers + only issue/warning/caveat commentary + real command failures, filtering out noisy progress logs to save context tokens). Set detail_level='full' only when full step-by-step commentary is needed.",
    inputSchema: {
      type: "object",
      properties: {
        thread: { type: "string", description: "Logical bridge channel name (if bound to a Codex session)." },
        codex_thread_id: { type: "string", description: "Explicit Codex session UUID (from codex_sessions). Overrides thread." },
        last_turns: { type: "integer", description: "Number of most recent turns to read (default 1, max 10)." },
        detail_level: {
          type: "string",
          enum: ["findings", "full"],
          description: "'findings' (default, token-efficient): full final answers + issue/caveat commentary + real failures. 'full': every progress commentary and raw issue.",
        },
        include_commentary: { type: "boolean", description: "Include commentary messages (default true)." },
        include_command_issues: { type: "boolean", description: "Include failed commands (default true)." },
        max_chars: { type: "integer", description: "Soft character limit warning threshold (default 24000)." },
      },
    },
  },
  {
    name: "codex_ask",
    description:
      "Run a local Codex task with the configured account. Return the final reply, findings, file changes and command issues.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "The question, review request, or engineering task for Codex." },
        thread: {
          type: "string",
          description: "Logical channel name (e.g. 'backend', 'default'). Reuses its saved Codex session unless new_session=true.",
        },
        codex_thread_id: { type: "string", description: "Optional explicit Codex session UUID to resume (e.g. a Codex Desktop thread)." },
        new_session: { type: "boolean", description: "If true, start a new headless Codex session and bind it to this thread." },
        in_workspace: {
          type: "boolean",
          description:
            "Explicitly declare whether this session belongs inside a registered workspace (true) or outside all workspaces (false). Required when creating a new session without an existing bound Desktop session.",
        },
        cwd: {
          type: "string",
          description:
            "Working directory. Required when in_workspace=true for a new session. Omit when in_workspace=false to use the dedicated non-workspace folder.",
        },
        sandbox: {
          type: "string",
          enum: ["workspace-write", "read-only"],
          description: "Defaults to 'workspace-write' when in_workspace=true, and 'read-only' when in_workspace=false.",
        },
        mode: {
          type: "string",
          enum: ["sync", "async"],
          description: "'sync' (default) waits up to timeout_seconds then auto-promotes to async; 'async' returns job_id immediately.",
        },
        timeout_seconds: { type: "integer", description: "Max seconds to wait in sync mode before promoting to background job (default 180, max 600)." },
        model: { type: "string", description: "Optional Codex model override." },
        reasoning_effort: { type: "string", enum: EFFORTS, description: "Override the default reasoning effort for this job." },
        log_to_mailbox: {
          type: "boolean",
          description: "If true (default), mirror full prompt, commentary findings, warnings, and reply into the shared mailbox & Markdown transcript.",
        },
      },
      required: ["prompt"],
    },
  },
  {
    name: "codex_job_status",
    description:
      "Check status, workspace info, full reply, commentary findings, command issues, or log tail of an async Codex job, list recent jobs, or cancel a running job.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", description: "Job ID returned by codex_ask. Omit to list the 10 most recent jobs." },
        cancel: { type: "boolean", description: "If true and job_id is running, terminate the Codex child process." },
      },
    },
  },
  {
    name: "codex_sessions",
    description:
      "List registered Codex Desktop workspaces, bridge channel bindings (with in_workspace / workspace_name / visible_in_desktop), and recent Codex Desktop (source='vscode') sessions.",
    inputSchema: {
      type: "object",
      properties: {
        include_desktop: { type: "boolean", description: "Include recent Codex Desktop sessions (default true)." },
        limit: { type: "integer", description: "Max desktop sessions to include (default 12)." },
      },
    },
  },
];

const EXPOSED_TOOLS = [
  ...(ROLE === "antigravity" ? DIRECT_CODEX_TOOLS : []),
  ...(values["enable-mailbox"] ? MAILBOX_TOOLS : []),
];

function binaryInfo() {
  try { return { codex_binary: resolveCodexBinary() }; }
  catch (err) { return { codex_binary: null, codex_binary_error: err.message }; }
}

function effectiveSettings(model, effort) {
  const cfg = defaults();
  return { effective_model: model || cfg.model || null, effective_reasoning_effort: effort || cfg.reasoning_effort || null };
}

// ---------- Tool Handlers ----------

async function handleToolCall(name, params = {}) {
  if (!EXPOSED_TOOLS.some(t => t.name === name)) throw new Error("Unavailable tool: " + name);
  if (name === "mailbox_post") {
    const content = String(params.content || "").trim();
    if (!content) throw new Error("content is required.");
    const thread = String(params.thread || "default").trim() || "default";
    const defaultRecipient = ROLE === "antigravity" ? "codex" : "antigravity";
    const recipient = params.to || defaultRecipient;
    const kind = params.kind || "chat";
    const title = params.title ? String(params.title) : null;
    const codexThreadId = params.codex_thread_id ? String(params.codex_thread_id) : null;
    const cwd = params.cwd ? String(params.cwd) : null;

    const { id, createdAt, wsInfo } = insertMailboxMessage({
      thread,
      sender: ROLE,
      recipient,
      kind,
      title,
      content,
      codexThreadId,
      cwd,
    });

    return {
      ok: true,
      id,
      thread,
      sender: ROLE,
      recipient,
      kind,
      in_workspace: wsInfo.in_workspace,
      workspace_name: wsInfo.workspace_name,
      cwd: wsInfo.cwd,
      created_at: createdAt,
      transcript_path: path.join(TRANSCRIPTS_DIR, `${safeThreadFile(thread)}.md`),
    };
  }

  if (name === "mailbox_read") {
    const thread = params.thread ? String(params.thread).trim() : null;
    const unreadOnly = params.unread_only !== false;
    const markRead = params.mark_read !== false;
    const limit = Math.min(Math.max(Number(params.limit || 20), 1), 100);
    const readCol = ROLE === "antigravity" ? "read_by_antigravity" : "read_by_codex";

    const conditions = [];
    const bind = [];
    if (thread) {
      conditions.push("thread = ?");
      bind.push(thread);
    }
    if (unreadOnly) {
      conditions.push(`${readCol} = 0`);
      conditions.push("(recipient = ? OR recipient = 'all')");
      bind.push(ROLE);
    }
    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = db
      .prepare(`SELECT * FROM messages ${whereSql} ORDER BY id DESC LIMIT ?`)
      .all(...bind, limit)
      .reverse();

    if (markRead && rows.length > 0) {
      const stmt = db.prepare(`UPDATE messages SET ${readCol} = 1 WHERE id = ?`);
      for (const r of rows) stmt.run(r.id);
    }

    return {
      role: ROLE,
      count: rows.length,
      unread_only: unreadOnly,
      marked_read: markRead,
      messages: rows.map((r) => ({
        id: r.id,
        thread: r.thread,
        sender: r.sender,
        recipient: r.recipient,
        kind: r.kind,
        title: r.title,
        content: r.content,
        codex_thread_id: r.codex_thread_id,
        created_at: r.created_at,
      })),
    };
  }

  if (name === "mailbox_threads") {
    const readCol = ROLE === "antigravity" ? "read_by_antigravity" : "read_by_codex";
    const threads = db.prepare("SELECT * FROM threads ORDER BY updated_at DESC").all();
    const list = threads.map((t) => {
      const unread = db
        .prepare(
          `SELECT COUNT(*) AS c FROM messages WHERE thread = ? AND ${readCol} = 0 AND (recipient = ? OR recipient = 'all')`
        )
        .get(t.name, ROLE).c;
      const total = db.prepare("SELECT COUNT(*) AS c FROM messages WHERE thread = ?").get(t.name).c;
      const last = db
        .prepare("SELECT id, sender, recipient, kind, title, content, created_at FROM messages WHERE thread = ? ORDER BY id DESC LIMIT 1")
        .get(t.name);
      return {
        thread: t.name,
        codex_thread_id: t.codex_thread_id,
        in_workspace: Boolean(t.in_workspace),
        workspace_name: t.workspace_name,
        cwd: t.cwd,
        visible_in_desktop: Boolean(t.visible_in_desktop),
        unread_for_me: unread,
        total_messages: total,
        updated_at: t.updated_at,
        transcript_path: path.join(TRANSCRIPTS_DIR, `${safeThreadFile(t.name)}.md`),
        last_message: last
          ? {
              id: last.id,
              sender: last.sender,
              recipient: last.recipient,
              kind: last.kind,
              title: last.title,
              preview: String(last.content || "").slice(0, 160),
              created_at: last.created_at,
            }
          : null,
      };
    });
    return { role: ROLE, registered_workspaces: readRegisteredWorkspaces(), threads: list };
  }

  if (ROLE !== "antigravity") {
    throw new Error(`Tool '${name}' is not available in role '${ROLE}'.`);
  }

  if (name === "codex_bind_session") {
    const thread = String(params.thread || "").trim();
    const codexThreadId = String(params.codex_thread_id || "").trim();
    if (!thread || !codexThreadId) throw new Error("thread and codex_thread_id are required.");
    const meta = lookupCodexThreadMeta(codexThreadId);
    if (!meta) {
      throw new Error(`Codex session '${codexThreadId}' was not found in ~/.codex/state_5.sqlite.`);
    }
    upsertThread(thread, {
      codexThreadId,
      cwd: meta.cwd,
      inWorkspace: meta.in_workspace,
      workspaceName: meta.workspace_name,
      visibleInDesktop: meta.visible_in_desktop,
    });
    return { ok: true, thread, ...meta };
  }

  if (name === "codex_read_thread") {
    let codexThreadId = params.codex_thread_id ? String(params.codex_thread_id).trim() : null;
    const thread = params.thread ? String(params.thread).trim() : null;
    if (!codexThreadId && thread) {
      const row = db.prepare("SELECT codex_thread_id FROM threads WHERE name = ?").get(thread);
      codexThreadId = row?.codex_thread_id || null;
    }
    if (!codexThreadId) {
      throw new Error("Provide codex_thread_id (from codex_sessions) or a bound bridge thread name.");
    }
    const meta = lookupCodexThreadMeta(codexThreadId);
    if (!meta || !meta.rollout_path) {
      throw new Error(`Could not find rollout_path for Codex session '${codexThreadId}'.`);
    }
    const lastTurns = Math.min(Math.max(Number(params.last_turns || 1), 1), 10);
    const detailLevel = params.detail_level === "full" ? "full" : "findings";
    const includeCommentary = params.include_commentary !== false;
    const includeCommandIssues = params.include_command_issues !== false;
    const maxChars = Math.min(Math.max(Number(params.max_chars || 24000), 4000), 200000);
    const parsed = readCodexRolloutTurns(meta.rollout_path, {
      lastTurns,
      detailLevel,
      includeCommentary,
      includeCommandIssues,
      maxChars,
    });
    return {
      codex_thread_id: meta.codex_thread_id,
      in_workspace: meta.in_workspace,
      workspace_name: meta.workspace_name,
      cwd: meta.cwd,
      visible_in_desktop: meta.visible_in_desktop,
      ...parsed,
    };
  }

  if (name === "codex_ask") {
    const prompt = String(params.prompt || "").trim();
    if (!prompt) throw new Error("prompt is required.");
    const thread = String(params.thread || "default").trim() || "default";
    const codexThreadId = params.codex_thread_id ? String(params.codex_thread_id).trim() : null;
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
    const mode = params.mode === "async" ? "async" : "sync";
    const timeoutSec = Math.min(Math.max(Number(params.timeout_seconds || 180), 10), 600);
    const model = params.model ? String(params.model).trim() : null;
    const logToMailbox = params.log_to_mailbox !== false;

    const effective = effectiveSettings(model, reasoningEffort);
    const started = startCodexJob({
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

    if (mode === "async") {
      return {
        ...effective,
        mode: "async",
        status: "running",
        job_id: started.jobId,
        thread,
        codex_thread_id: started.resumeId,
        in_workspace: started.wsInfo.in_workspace,
        workspace_name: started.wsInfo.workspace_name,
        cwd: started.wsInfo.cwd,
        visible_in_desktop: started.visibleInDesktop,
        sandbox: started.effectiveSandbox,
        log_path: started.logPath,
        hint: "Codex is running in the background. Call codex_job_status(job_id) to inspect progress or fetch the full verbatim reply and commentary.",
      };
    }

    let timer;
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ __timedOut: true }), timeoutSec * 1000);
    });

    const outcome = await Promise.race([started.completionPromise, timeoutPromise]);
    clearTimeout(timer);

    if (outcome && outcome.__timedOut) {
      const live = activeJobs.get(started.jobId);
      if (live) live.setNotifyOnComplete(true);
      const snap = getJobSnapshot(started.jobId);
      return {
        ...effective,
        mode: "promoted_to_async",
        status: "running",
        job_id: started.jobId,
        thread,
        codex_thread_id: snap?.codex_thread_id || started.resumeId,
        in_workspace: started.wsInfo.in_workspace,
        workspace_name: started.wsInfo.workspace_name,
        cwd: started.wsInfo.cwd,
        visible_in_desktop: started.visibleInDesktop,
        log_path: started.logPath,
        message: `Codex is still working after ${timeoutSec}s and was promoted to a background job (not killed). Poll with codex_job_status('${started.jobId}').`,
      };
    }

    return { ...outcome, ...effective };
  }

  if (name === "codex_job_status") {
    const jobId = params.job_id ? String(params.job_id).trim() : null;
    if (!jobId && params.cancel === true) throw new Error("job_id is required.");
    if (!jobId) {
      const roots = readRegisteredWorkspaces();
      const rows = db
        .prepare("SELECT job_id, thread, codex_thread_id, status, cwd, created_at, updated_at FROM jobs ORDER BY created_at DESC LIMIT 10")
        .all()
        .map((r) => ({ ...r, ...classifyWorkspace(r.cwd, roots) }));
      return { jobs: rows };
    }

    if (params.cancel === true) {
      const result = await requestCancellation(db, DATA_DIR, jobId, activeJobs.get(jobId)?.child);
      return { ...getJobSnapshot(jobId), ...result };
    }

    const snap = getJobSnapshot(jobId);
    if (!snap) throw new Error(`Job not found: ${jobId}`);
    return snap;
  }

  if (name === "codex_sessions") {
    const includeDesktop = params.include_desktop !== false;
    const limit = Math.min(Math.max(Number(params.limit || 12), 1), 50);
    const bridgeThreads = db
      .prepare("SELECT * FROM threads ORDER BY updated_at DESC")
      .all()
      .map((t) => ({
        thread: t.name,
        codex_thread_id: t.codex_thread_id,
        in_workspace: Boolean(t.in_workspace),
        workspace_name: t.workspace_name,
        cwd: t.cwd,
        visible_in_desktop: Boolean(t.visible_in_desktop),
        updated_at: t.updated_at,
      }));
    return {
      ...effectiveSettings(),
      registered_workspaces: readRegisteredWorkspaces(),
      non_workspace_dir: NON_WORKSPACE_DIR,
      bridge_threads: bridgeThreads,
      desktop_sessions: includeDesktop ? readDesktopSessions(limit) : [],
      ...binaryInfo(),
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

// ---------- Minimal Stdio MCP JSON-RPC 2.0 Server ----------

function sendJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;
  const hasId = id !== undefined && id !== null;

  try {
    if (method === "initialize") {
      const requested = params?.protocolVersion || "2024-11-05";
      if (hasId) {
        sendJson({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: requested,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "agy-codex-bridge", version: "1.2.0" },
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
      if (hasId) sendJson({ jsonrpc: "2.0", id, result: { tools: EXPOSED_TOOLS } });
      return;
    }
    if (method === "resources/list") {
      if (hasId) sendJson({ jsonrpc: "2.0", id, result: { resources: [] } });
      return;
    }
    if (method === "prompts/list") {
      if (hasId) sendJson({ jsonrpc: "2.0", id, result: { prompts: [] } });
      return;
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const resultObj = await handleToolCall(toolName, toolArgs);
        if (hasId) {
          sendJson({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(resultObj, null, 2) }],
              isError: false,
            },
          });
        }
      } catch (toolErr) {
        if (hasId) {
          sendJson({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: `Error: ${toolErr.message}` }],
              isError: true,
            },
          });
        }
      }
      return;
    }

    if (hasId) {
      sendJson({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (err) {
    if (hasId) {
      sendJson({ jsonrpc: "2.0", id, error: { code: -32603, message: err.message || "Internal error" } });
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
    process.stderr.write(`[agy-codex-bridge] Malformed JSON line: ${err.message}\n`);
    return;
  }
  handleMessage(parsed).catch((err) => {
    process.stderr.write(`[agy-codex-bridge] Unhandled error: ${err.stack || err.message}\n`);
  });
});

process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
