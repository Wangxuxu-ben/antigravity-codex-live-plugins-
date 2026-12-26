import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { parseArgs } from "node:util";
import {
  DatabaseSync, CODEX_HOME, CODEX_STATE_DB, EFFORTS, dataDir, resolveCodexBinary,
  createDispatcher, effectiveSettings, filterCommentaryByDetail, filterCommandIssuesByDetail,
  formatCommand, requestCancellation,
} from "./runtime.mjs";

const { values } = parseArgs({ options: {
  role: { type: "string", default: "antigravity" },
  "data-dir": { type: "string" },
  "enable-mailbox": { type: "boolean", default: false },
}});
const ROLE = values.role;
if (!["antigravity", "codex"].includes(ROLE)) throw new Error("Expected --role antigravity or codex.");
const DATA_DIR = dataDir(values["data-dir"]);
const {
  db, activeJobs, dispatch, getJobSnapshot, classifyWorkspace, lookupCodexThreadMeta,
  readRegisteredWorkspaces, upsertThread, insertMailboxMessage, safeThreadFile, TRANSCRIPTS_DIR, NON_WORKSPACE_DIR,
} = createDispatcher(DATA_DIR);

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
        new_session: { type: "boolean", description: "If true, start a new Codex session (Desktop-visible when app-server is available, with automatic headless fallback) and bind it to this thread." },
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
    const { started, effective, thread, mode } = dispatch(params);
    const timeoutSec = Math.min(Math.max(Number(params.timeout_seconds || 180), 10), 600);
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
