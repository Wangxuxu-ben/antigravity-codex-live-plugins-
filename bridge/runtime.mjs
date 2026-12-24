// Shared by the stdio servers and doctor. Importing this module never opens bridge.db.
import { setTimeout as delay } from "node:timers/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
