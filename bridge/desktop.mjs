import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import fs from "node:fs";

const { command, baseArgs = [], cwd, sandbox, model, name } = JSON.parse(process.argv[2]);
const server = spawn(command, [...baseArgs, "app-server", "--listen", "stdio://"], {
  cwd,
  windowsHide: true,
  stdio: ["pipe", "pipe", "ignore"],
});
const lines = createInterface({ input: server.stdout });
const messages = lines[Symbol.asyncIterator]();
let seq = 0;

async function rpc(method, params) {
  const id = ++seq;
  server.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n");
  while (true) {
    const { value: line, done } = await messages.next();
    if (done) break;
    const trimmed = String(line || "").trim();
    if (!trimmed.startsWith("{")) continue;
    let m;
    try {
      m = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (m.id !== id) continue;
    if (m.error) throw new Error(m.error.message || JSON.stringify(m.error));
    return m.result;
  }
  throw new Error("Codex app-server disconnected");
}

const timer = setTimeout(() => {
  try {
    server.kill();
  } catch {
    // ignore
  }
}, 6500);

try {
  await rpc("initialize", { clientInfo: { name: "codex_live", version: "1.0.0" }, capabilities: {} });
  server.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }) + "\n");
  const { thread } = await rpc("thread/start", {
    cwd,
    sandbox,
    approvalPolicy: "never",
    ephemeral: false,
    ...(model ? { model } : {}),
  });
  if (!thread || thread.source !== "vscode" || !/^[a-f0-9-]{36}$/.test(thread.id || "")) {
    throw new Error("Unsupported Codex thread type");
  }
  if (name) {
    await rpc("thread/name/set", { threadId: thread.id, name }).catch(() => {});
  }
  if (thread.path && !fs.existsSync(thread.path)) {
    throw new Error("Session rollout file was not saved");
  }
  console.log(thread.id);
} finally {
  clearTimeout(timer);
  try {
    server.kill();
  } catch {
    // ignore
  }
  lines.close();
  server.stdout.destroy();
  server.stdin.destroy();
  server.unref();
}
