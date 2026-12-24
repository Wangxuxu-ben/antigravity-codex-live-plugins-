#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = import.meta.dirname;
const [major, minor] = process.versions.node.split(".").map(Number);
const flags = (major === 22 && minor < 13) || (major === 23 && minor < 4)
  ? ["--experimental-sqlite"] : [];
function report(level, message) {
  console.log("[" + level + "] " + message);
  if (level === "FAIL") process.exitCode = 1;
}
async function check(label, fn) {
  try { report("OK", label + " " + await fn()); }
  catch (err) { report("FAIL", label + " " + err.message); }
}

if (major < 22 || (major === 22 && minor < 5)) {
  report("FAIL", "Node >= 22.5 required, found " + process.version);
  process.exit(1);
}
if (flags.length && !process.execArgv.includes(flags[0])) {
  const run = spawnSync(process.execPath, [...flags, import.meta.filename], { stdio: "inherit" });
  process.exit(run.status ?? 1);
}
report("OK", "Node " + process.version);
await check("node:sqlite", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  new DatabaseSync(":memory:").close();
  return "available";
});

await check("Runtime", async () => {
  const runtime = await import("../bridge/runtime.mjs");
  await check("Codex CLI", () => {
    const bin = runtime.resolveCodexBinary();
    return [bin.command, ...bin.baseArgs].join(" ");
  });
  report(fs.existsSync(runtime.CONFIG) ? "OK" : "WARN", "Config " + runtime.CONFIG +
    (fs.existsSync(runtime.CONFIG) ? "" : " (missing, defaults will apply)"));
  const roots = runtime.readRegisteredWorkspaces();
  report(roots.length ? "OK" : "WARN", "Registered workspaces: " + roots.length);
  for (const w of roots) console.log("  " + w.workspace_name + " [" + w.source + "] " + w.root_path);
  if (!roots.length) console.log("  Open a folder in Codex Desktop or register it in workspaces.json or CODEX_BRIDGE_WORKSPACES.");
  return "loaded";
});
await check("Viewer HTML", () => {
  const html = path.resolve(root, "../viewer/dist/app.html");
  const stat = fs.statSync(html);
  if (!stat.isFile() || !stat.size) throw new Error("Missing or empty " + html);
  return html;
});

function smoke(server, dir, required) {
  const requests = [
    { id: 1, method: "initialize", params: {
      protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "doctor", version: "1" },
    }},
    { method: "notifications/initialized" },
    { id: 2, method: "tools/list" },
  ];
  const run = spawnSync(process.execPath, [...flags, path.resolve(root, "..", server, "server.mjs"), "--data-dir", dir], {
    env: { ...process.env, CODEX_HOME: path.join(dir, "home"), CODEX_BRIDGE_DATA_DIR: dir,
      CODEX_BRIDGE_NON_WORKSPACE_DIR: path.join(dir, "scratch") },
    input: requests.map(r => JSON.stringify({ jsonrpc: "2.0", ...r }) + "\n").join(""),
    encoding: "utf8", windowsHide: true, timeout: 10000,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(run.stderr || "Server exited " + run.status);
  const replies = run.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const init = replies.find(r => r.id === 1)?.result;
  const names = replies.find(r => r.id === 2)?.result?.tools?.map(t => t.name);
  if (!init?.serverInfo || !names || !required.every(n => names.includes(n)) || names.length !== required.length)
    throw new Error("Unexpected MCP handshake or tools: " + run.stdout.slice(0, 500));
  return "initialize + tools/list (" + names.length + " tools)";
}

await check("Isolated smoke tests", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-live-doctor-"));
  try {
    await check("Bridge", () => smoke("bridge", dir, [
      "codex_ask", "codex_sessions", "codex_read_thread", "codex_job_status", "codex_bind_session",
    ]));
    await check("Viewer", () => smoke("viewer", dir, [
      "open_codex_live", "codex_live_state", "codex_live_cancel_job", "codex_live_set_config", "codex_live_send",
    ]));
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
  return "finished";
});
