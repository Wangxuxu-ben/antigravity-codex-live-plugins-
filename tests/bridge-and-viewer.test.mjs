import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "../bridge/runtime.mjs";
import { setTimeout as delay } from "node:timers/promises";

const root = path.resolve(import.meta.dirname, "..");
const json = JSON.stringify;

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(import.meta.dirname, "isolated-"));
  const data = fs.mkdtempSync(path.join(dir, "data-"));
  const home = fs.mkdtempSync(path.join(dir, "home-"));
  const cwd = path.join(dir, "sample project");
  const cli = path.join(dir, "codex.mjs");
  const html = path.join(dir, "mock.html");
  const config = path.join(home, "config.toml");
  const dbPath = path.join(data, "bridge.db");
  fs.mkdirSync(cwd);
  fs.writeFileSync(html, "<main>Mock app</main>");
  fs.writeFileSync(cli, `
    if (process.argv[2] === "app-server") process.exit(1);
    let prompt = "";
    for await (const chunk of process.stdin) prompt += chunk;
    console.log(JSON.stringify({type:"thread.started",thread_id:"mock-session"}));
    if (prompt === "wait") {
      console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",phase:"commentary",text:"Working"}}));
      setTimeout(() => {}, 12000);
    }
    else console.log(JSON.stringify({type:"item.completed",item:{
      type:"agent_message",text:JSON.stringify(process.argv.slice(2))
    }}));
  `);
  fs.writeFileSync(path.join(data, "workspaces.json"), json({workspaces: [cwd, path.join(dir, "second")]}));
  const env = { ...process.env, CODEX_HOME: home, CODEX_CLI_PATH: cli,
    CODEX_BRIDGE_DATA_DIR: data, CODEX_BRIDGE_WORKSPACES_FILE: "",
    CODEX_BRIDGE_WORKSPACES: json([{name:"backend", path:cwd}]),
    CODEX_BRIDGE_NON_WORKSPACE_DIR: "", CODEX_LIVE_APP_HTML: html,
    TEMP: dir, TMP: dir, TMPDIR: dir };
  const clients = [];
  t.after(async () => {
    for (const child of clients) {
      if (child.exitCode !== null || child.signalCode) continue;
      const done = once(child, "close");
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 1500);
      await done;
      clearTimeout(timer);
    }
    fs.rmSync(dir, { recursive:true, force:true, maxRetries:5 });
  });

  async function start(server, args = []) {
    const child = spawn(process.execPath, [
      ...process.execArgv.filter(x => x === "--experimental-sqlite"),
      path.join(root, server, "server.mjs"), ...args,
    ], { env, cwd:dir, windowsHide:true });
    clients.push(child);
    const lines = readline.createInterface({ input:child.stdout })[Symbol.asyncIterator]();
    let stderr = "", id = 0;
    child.stderr.on("data", chunk => { stderr += chunk; });
    async function rpc(method, params = {}) {
      child.stdin.write(json({jsonrpc:"2.0",id:++id,method,params}) + "\n");
      const timer = setTimeout(() => child.kill(), 10000);
      const {value,done} = await lines.next();
      clearTimeout(timer);
      assert.equal(done,false,stderr);
      const reply = JSON.parse(value);
      assert.equal(reply.id,id);
      assert.ifError(reply.error);
      return reply.result;
    }
    const init = await rpc("initialize", {protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"test",version:"1"}});
    assert.ok(init.serverInfo.name);
    child.stdin.write(json({jsonrpc:"2.0",method:"notifications/initialized"}) + "\n");
    const {tools} = await rpc("tools/list");
    async function call(name, args = {}, error) {
      const r = await rpc("tools/call", {name,arguments:args});
      const text = r.content[0].text;
      if (error) {
        assert.ok(r.isError, text);
        assert.match(text,error);
        return;
      }
      assert.ok(!r.isError,text);
      return r.structuredContent ?? JSON.parse(text);
    }
    return {rpc,call,tools};
  }
  return {dir,data,home,cwd,config,dbPath,start,env,cli};
}

test("Bridge handshake, mailbox gating, merged workspace sources and config defaults", async t => {
  const f = fixture(t);
  fs.writeFileSync(f.config, 'model = "demo"\nmodel_reasoning_effort = "high"\n[profile]\nmodel = "ignored"\n');
  const db = new DatabaseSync(path.join(f.home,"state_5.sqlite"));
  db.exec("CREATE TABLE projects(id INTEGER,name TEXT); CREATE TABLE project_roots(project_id INTEGER,path TEXT); INSERT INTO projects VALUES(1,'desktop')");
  const add = db.prepare("INSERT INTO project_roots VALUES(1,?)");
  add.run(f.cwd);
  add.run(path.join(f.dir,"third"));
  db.close();
  const b = await f.start("bridge");
  assert.deepEqual(b.tools.map(x => x.name).sort(), ["codex_ask","codex_bind_session","codex_job_status","codex_read_thread","codex_sessions"]);
  await b.call("mailbox_post",{content:"blocked"},/unavailable/i);
  const s = await b.call("codex_sessions");
  assert.deepEqual(s.registered_workspaces.map(w => w.workspace_name),["backend","second","desktop"]);
  assert.ok(s.registered_workspaces.every(w => w.source && "project_id" in w && w.root_path));
  assert.equal(s.effective_model,"demo");
  assert.equal(s.effective_reasoning_effort,"high");
  assert.equal(s.non_workspace_dir,path.join(f.data,"scratch-non-workspace"));
  const extra = path.join(f.dir,"extra.json");
  fs.writeFileSync(extra,json([path.join(f.dir,"fourth")]));
  f.env.CODEX_BRIDGE_WORKSPACES_FILE = extra;
  f.env.CODEX_BRIDGE_WORKSPACES = [f.cwd,path.join(f.dir,"fifth")].join(path.delimiter);
  const m = await f.start("bridge",["--enable-mailbox","--data-dir",f.data]);
  assert.equal(m.tools.length,8);
  assert.deepEqual((await m.call("codex_sessions")).registered_workspaces.map(w => w.workspace_name),
    ["sample project","fifth","fourth","desktop"]);
});

test("PATH discovery resolves npm wrappers without a shell", async t => {
  const f = fixture(t);
  delete f.env.CODEX_CLI_PATH;
  f.env.PATH = f.dir;
  const windows = process.platform === "win32";
  const bin = path.join(f.dir, windows ? "node_modules/@openai/codex/bin/codex.js" : "codex");
  fs.mkdirSync(path.dirname(bin),{recursive:true});
  fs.writeFileSync(bin,"",{mode:0o700});
  if (windows) fs.writeFileSync(path.join(f.dir,"codex.cmd"),"");
  const b = await f.start("bridge");
  const s = await b.call("codex_sessions");
  assert.deepEqual(s.codex_binary, windows ? {command:process.execPath,baseArgs:[bin]} : {command:bin,baseArgs:[]});
});

test("Workspace boundary, resume validation, CLI overrides and Markdown without mailbox tools", async t => {
  const f = fixture(t);
  fs.writeFileSync(f.config,'model = "base"\nmodel_reasoning_effort = "medium"\nCODEX_CLI_PATH = '+json(f.cli)+'\n');
  delete f.env.CODEX_CLI_PATH;
  const {call} = await f.start("bridge");
  const ask = (args,error) => call("codex_ask",{prompt:"hello",...args},error);
  await ask({in_workspace:true,cwd:f.cwd+"-other"},/in_workspace=true.*workspaces.json/);
  await ask({in_workspace:false,cwd:f.cwd},/in_workspace=false.*registered workspace/);
  await ask({in_workspace:true,cwd:f.cwd,reasoning_effort:"none"},/Invalid reasoning/);
  const link = path.join(f.cwd, "external");
  fs.symlinkSync(f.home,link,process.platform === "win32" ? "junction" : "dir");
  await ask({in_workspace:true,cwd:path.join(link,"new")},/symbolic link/);
  assert.equal(fs.existsSync(path.join(f.home,"new")),false);
  const result = await ask({in_workspace:true,cwd:f.cwd,model:"override",reasoning_effort:"xhigh"});
  assert.equal(result.status,"completed",result.error);
  assert.equal(result.effective_model,"override");
  assert.equal(result.effective_reasoning_effort,"xhigh");
  const args = JSON.parse(result.reply);
  assert.equal(args[args.indexOf("-m")+1],"override");
  assert.equal(args[args.indexOf("--effort")+1],"xhigh");
  assert.match(fs.readFileSync(path.join(f.data,"transcripts/default.md"),"utf8"),/hello[\s\S]*override/);
  await ask({in_workspace:false},/in_workspace=false/);
  const resumed = await ask({in_workspace:true,reasoning_effort:"low"});
  const resumedArgs = JSON.parse(resumed.reply);
  assert.equal(resumedArgs[resumedArgs.indexOf("--effort")+1],"low");
  const fresh = await ask({new_session:true,in_workspace:false,log_to_mailbox:false});
  assert.equal(fresh.effective_model,"base");
  assert.equal(fresh.effective_reasoning_effort,"medium");
  assert.equal(fresh.sandbox,"read-only");
});

test("Viewer handshake, missing DB, resource override and atomic config creation and update", async t => {
  const f = fixture(t);
  f.env.CODEX_HOME = path.join(f.home,"new");
  f.env.CODEX_BRIDGE_DATA_DIR = path.join(f.dir,"unused");
  const {rpc,call,tools} = await f.start("viewer",["--data-dir",f.data]);
  assert.deepEqual(tools.map(x=>x.name).sort(), [
    "codex_live_cancel_job","codex_live_send","codex_live_set_config","codex_live_state","open_codex_live"
  ]);
  const send = tools.find(x=>x.name==="codex_live_send");
  assert.deepEqual(send._meta.ui.visibility,["app"]);
  assert.deepEqual(send.inputSchema.required,["prompt"]);
  assert.deepEqual(tools.find(x=>x.name==="codex_live_cancel_job")._meta.ui.visibility,["app"]);
  const {resources} = await rpc("resources/list");
  assert.equal(resources[0].uri,"ui://codex-live/app.html");
  assert.equal((await rpc("resources/read",{uri:resources[0].uri})).contents[0].text,"<main>Mock app</main>");
  const state = await call("codex_live_state");
  assert.equal(state.db_missing,true);
  assert.deepEqual(state.setup_info,{registered_workspaces_count:2,codex_config_exists:false,data_dir:f.data,
    workspaces:[
      {workspace_name:"backend",root_path:f.cwd,source:"env"},
      {workspace_name:"second",root_path:path.join(f.dir,"second"),source:"workspaces.json"}
    ]});
  assert.ok(!fs.existsSync(f.dbPath));
  const config = path.join(f.env.CODEX_HOME,"config.toml");
  await call("codex_live_set_config",{model:"demo",reasoning_effort:"high"});
  fs.appendFileSync(config,'\n[profile]\nmodel = "private"\n');
  const changed = await call("codex_live_set_config",{reasoning_effort:"minimal"});
  assert.equal(changed.codex_config.reasoning_effort,"minimal");
  assert.match(fs.readFileSync(config,"utf8"),/model = "demo"[\s\S]*model = "private"/);
  await call("codex_live_set_config",{model:"bad\nvalue"},/invalid/i);
  assert.equal((await call("codex_live_state")).setup_info.codex_config_exists,true);
  assert.deepEqual(fs.readdirSync(f.env.CODEX_HOME),["config.toml"]);
});

test("Viewer JSONL timeline, rollout actions, workspace metadata and cancellation validation", async t => {
  const f = fixture(t);
  await f.start("bridge");
  const log = path.join(f.data,"job.jsonl");
  const shells = ["powershell.exe -Command","pwsh -Command","/bin/bash -lc","/bin/zsh -lc","bash -lc","sh -c"];
  const items = [{type:"agent_message",phase:"commentary",text:"Reviewing"},
    ...shells.map((sh,i)=>({type:"command_execution",command:sh+" 'echo "+i+"'",exit_code:i===1?1:0})),
    {type:"file_change",changes:[{path:"a.txt",kind:"add"}]},
    {type:"error",severity:"warning",message:"check this"}];
  fs.writeFileSync(log,items.map(item=>json({type:"item.completed",item})).join("\n")+"\n[STDERR] stderr message\n");
  const sessions = path.join(f.home,"sessions/2025/10/01");
  fs.mkdirSync(sessions,{recursive:true});
  const rollout = path.join(sessions,"rollout-example-id.jsonl");
  fs.writeFileSync(rollout,json({type:"response_item",payload:{type:"custom_tool_call",name:"monitor",input:'{"yield_time_ms":120000}'}})+"\n");
  const db = new DatabaseSync(f.dbPath);
  const now = new Date().toISOString();
  db.prepare("INSERT INTO threads(name,cwd,in_workspace,workspace_name,updated_at) VALUES('backend',?,1,'backend',?)").run(f.cwd,now);
  db.prepare("INSERT INTO jobs(job_id,thread,codex_thread_id,cwd,sandbox,status,pid,prompt,log_path,created_at,updated_at) VALUES('running','backend','example-id',?,'read-only','running',?,'test',?,?,?)")
    .run(f.cwd,process.pid,log,now,now);
  db.close();
  const {call} = await f.start("viewer");
  const probe = new DatabaseSync(f.dbPath,{readOnly:true});
  const dataVersion = () => probe.prepare("PRAGMA data_version").get().data_version;
  const before = dataVersion();
  const state = await call("codex_live_state");
  assert.equal(dataVersion(),before);
  probe.close();
  const j = state.jobs[0];
  for (const row of [j,state.threads[0]]) {
    assert.equal(row.in_workspace,true);
    assert.equal(row.workspace_name,"backend");
  }
  assert.equal(j.commentaries[0].text,"Reviewing");
  assert.deepEqual(j.timeline.filter(x=>x.kind==="command").map(x=>x.command),shells.map((_,i)=>"echo "+i));
  assert.equal(j.commands_total,6);
  assert.equal(j.failed_command_count,1);
  assert.equal(j.file_change_count,1);
  assert.deepEqual(j.log_warnings,["check this"]);
  assert.deepEqual(j.log_errors,["stderr message"]);
  assert.deepEqual(j.rollout_action_info,{kind:"monitor_wait",minutes:2});
  assert.match(j.rollout_action,/Monitoring/);
  fs.appendFileSync(rollout,json({type:"response_item",payload:{type:"function_call",name:"inspect"}})+"\n");
  assert.deepEqual((await call("codex_live_state")).jobs[0].rollout_action_info,{kind:"tool",name:"inspect"});
  await call("codex_live_cancel_job",{},/required/);
  await call("codex_live_cancel_job",{job_id:"missing"},/not found/i);
  assert.deepEqual(await call("codex_live_cancel_job",{job_id:"running"}),
    {ok:true,job_id:"running",killed:false,status:"cancelled"});
  await call("codex_live_cancel_job",{job_id:"running"},/not running/);
  assert.equal((await call("codex_live_state")).jobs[0].rollout_action_info,null);
});

test("Cancel live child and recorded PID, preserving cancelled after child close", async t => {
  const f = fixture(t);
  const bridge = await f.start("bridge");
  const viewer = await f.start("viewer");
  const second = await f.start("bridge");
  for (const client of [bridge,viewer,second]) {
    const job = await bridge.call("codex_ask",{prompt:"wait",mode:"async",in_workspace:false,new_session:true});
    const result = client === viewer
      ? await client.call("codex_live_cancel_job",{job_id:job.job_id})
      : await client.call("codex_job_status",{job_id:job.job_id,cancel:true});
    assert.equal(result.killed,true);
    await delay(150);
    const status = await bridge.call("codex_job_status",{job_id:job.job_id});
    assert.equal(status.status,"cancelled");
    assert.equal(status.in_workspace,false);
  }
});

test("No hardcoded personal paths or secrets in release files", () => {
  const forbidden = /[A-Za-z]:\\Users\\[^\\/\s"']+|\/Users\/(?!you\b)[^/\s"']+|\/home\/(?!you\b)[^/\s"']+|sk-[A-Za-z0-9]{20,}|WindowsApps[\\/]OpenAI\.Codex_[0-9.]+/i;
  function scan(file) {
    const p = path.join(root,file);
    if (fs.statSync(p).isDirectory()) {
      for (const child of fs.readdirSync(p)) scan(path.join(file,child));
    } else {
      assert.doesNotMatch(fs.readFileSync(p,"utf8"),forbidden,file);
    }
  }
  for (const file of ["bridge","viewer/server.mjs","viewer/ui-src/app.mjs","scripts","plugin.json","mcp_config.json","rules","docs","README.md","README.zh-CN.md"]) scan(file);
});

test("Native installer copies the release, refuses overwrite and supports force updates", t => {
  const f = fixture(t);
  const windows = process.platform === "win32";
  if (!fs.existsSync(path.join(root,"viewer/dist/app.html")) || !fs.existsSync(path.join(root,"README.md")))
    return t.skip("Release assets not built yet");
  const target = path.join(f.dir, "test install");
  const args = windows
    ? ["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",path.join(root,"scripts/install.ps1"),"-Target",target]
    : [path.join(root,"scripts/install.sh"),"--target",target];
  function install(force = false) {
    return spawnSync(windows ? "powershell.exe" : "sh",
      force ? [...args, windows ? "-Force" : "--force"] : args,
      { cwd:f.dir, env:f.env, encoding:"utf8", timeout:30000, windowsHide:true });
  }
  const run = install();
  assert.equal(run.status,0,run.stderr + run.stdout);
  assert.match(run.stdout,/Viewer initialize/);
  assert.equal(fs.existsSync(path.join(target,"viewer/ui-src")),false);
  assert.equal(fs.existsSync(path.join(target,"tests")),false);
  const local = path.join(target,"workspaces.json");
  fs.writeFileSync(local,"[]");
  assert.notEqual(install().status,0);
  const updated = install(true);
  assert.equal(updated.status,0,updated.stderr + updated.stdout);
  assert.equal(fs.readFileSync(local,"utf8"),"[]");
  for (const file of ["bridge/runtime.mjs","viewer/server.mjs","viewer/dist/app.html","plugin.json","README.md","LICENSE"]) {
    assert.ok(fs.readFileSync(path.join(root,file)).equals(fs.readFileSync(path.join(target,file))),file);
  }
});

async function waitForJob(client, job, predicate) {
  let row;
  for (let i = 0; i < 100; i++) {
    const state = await client.call("codex_live_state", { thread:job.thread });
    row = state.jobs.find(j => j.job_id === job.job_id);
    if (row && predicate(row)) return row;
    await delay(40);
  }
  assert.fail("Job did not reach expected state: " + json(row));
}

test("Sidebar bootstraps the shared database, streams scratch output and cancels locally", async t => {
  const f = fixture(t);
  const viewer = await f.start("viewer");
  const send = (args,error) => viewer.call("codex_live_send",args,error);
  assert.equal((await viewer.call("codex_live_state")).db_missing,true);
  assert.equal(fs.existsSync(f.dbPath),false);
  await send({ prompt:" " },/prompt is required/);
  await send({ prompt:"bad", sandbox:"workspace-write" },/read-only/);
  await send({ prompt:"bad", in_workspace:false, cwd:f.cwd },/scratch/);
  await send({ prompt:"bad", in_workspace:true, cwd:f.home },/outside all registered/);
  const job = await send({prompt:"wait",model:"demo",reasoning_effort:"high"});
  assert.deepEqual(job,{
    ok:true,job_id:job.job_id,thread:"default",status:"running",cwd:path.join(f.data,"scratch-non-workspace"),
    in_workspace:false,workspace_name:null,sandbox:"read-only",effective_model:"demo",effective_reasoning_effort:"high",
  });
  const row = await waitForJob(viewer,job,j=>j.commentaries[0]?.text==="Working");
  assert.equal(row.status,"running");
  assert.equal(row.log_path,path.join(f.data,"jobs",job.job_id+".jsonl"));
  const db = new DatabaseSync(f.dbPath,{readOnly:true});
  try {
    assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode,"wal");
    assert.equal(db.prepare("SELECT content FROM messages").get().content,"wait");
    assert.equal(db.prepare("SELECT codex_thread_id FROM threads").get().codex_thread_id,"mock-session");
    assert.equal(db.prepare("SELECT job_id FROM jobs").get().job_id,job.job_id);
  } finally { db.close(); }
  assert.match(fs.readFileSync(path.join(f.data,"transcripts/default.md"),"utf8"),/wait/);
  await send({prompt:"collision",new_session:true},/Thread 'default' already has a running job\. Stop it or wait for completion before sending another message\./);
  const cancelled = await viewer.call("codex_live_cancel_job",{job_id:job.job_id});
  assert.equal(cancelled.killed,true);
  await delay(200);
  assert.equal((await viewer.call("codex_live_state")).jobs[0].status,"cancelled");
  await send({prompt:"bad",sandbox:"workspace-write"},/read-only/);
});

test("Workspace sends resume the saved session, enforce boundaries and recover dead jobs", async t => {
  const f = fixture(t);
  fs.writeFileSync(f.config,'model = "base"\nmodel_reasoning_effort = "medium"\n');
  const v = await f.start("viewer");
  const send = (args,error) => v.call("codex_live_send",{thread:"work",prompt:"hello",...args},error);
  const first = await send({new_session:true,in_workspace:true,cwd:f.cwd});
  assert.equal(first.sandbox,"workspace-write");
  assert.equal(first.workspace_name,"backend");
  assert.equal(first.effective_model,"base");
  assert.equal(first.effective_reasoning_effort,"medium");
  const completed = await waitForJob(v,first,j=>j.status==="completed");
  assert.equal(JSON.parse(completed.reply)[0],"exec");
  assert.match(fs.readFileSync(path.join(f.data,"transcripts/work.md"),"utf8"),/reply:/);
  await send({cwd:f.home},/cwd mismatch/);
  await send({in_workspace:false},/workspace mismatch/);
  const db = new DatabaseSync(f.dbPath);
  db.prepare("UPDATE jobs SET pid=0,status='running' WHERE job_id=?").run(first.job_id);
  db.close();
  const next = await send({sandbox:"read-only",model:"custom",reasoning_effort:"low"});
  assert.equal(next.sandbox,"read-only");
  assert.equal(next.cwd,f.cwd);
  assert.equal(next.in_workspace,true);
  assert.equal(next.workspace_name,"backend");
  const args = JSON.parse((await waitForJob(v,next,j=>j.status==="completed")).reply);
  assert.deepEqual(args.slice(0,2),["exec","resume"]);
  assert.ok(args.includes("mock-session"));
  assert.ok(args.includes('sandbox_mode="read-only"'));
  assert.equal(args[args.indexOf("--effort")+1],"low");
  assert.equal(args[args.indexOf("-m")+1],"custom");
  assert.equal((await v.call("codex_live_state",{thread:"work"})).jobs.find(j=>j.job_id===first.job_id).status,"interrupted");
  const bridge = await f.start("bridge");
  const fresh = await send({new_session:true,in_workspace:false});
  assert.equal(fresh.sandbox,"read-only");
  assert.equal(fresh.cwd,path.join(f.data,"scratch-non-workspace"));
  const freshRow = await waitForJob(v,fresh,j=>j.status==="completed");
  assert.ok(!JSON.parse(freshRow.reply).includes("resume"));
  const live = await send({prompt:"wait"});
  const stopped = await bridge.call("codex_job_status",{job_id:live.job_id,cancel:true});
  assert.equal(stopped.killed,true);
  await delay(200);
  assert.equal((await bridge.call("codex_job_status",{job_id:live.job_id})).status,"cancelled");
});

test("Independent MCP writers admit only one simultaneous send per channel", async t => {
  const f = fixture(t);
  const v = await f.start("viewer");
  const b = await f.start("bridge");
  const args = {thread:"race",prompt:"wait",in_workspace:false};
  const results = await Promise.all([
    v.rpc("tools/call",{name:"codex_live_send",arguments:args}),
    b.rpc("tools/call",{name:"codex_ask",arguments:{...args,mode:"async"}}),
  ]);
  const state = await v.call("codex_live_state");
  for (const job of state.jobs) await v.call("codex_live_cancel_job",{job_id:job.job_id});
  assert.equal(state.jobs.length,1);
  assert.equal(results.filter(r=>r.isError).length,1);
  assert.match(results.find(r=>r.isError).content[0].text,/already has a running job/);
});

test("Quota picks newest timestamp, resets expired buckets, and filters benign stderr", async t => {
  const f = fixture(t);
  const sessDir = path.join(f.home, "sessions", "2026", "12", "25");
  fs.mkdirSync(sessDir, { recursive: true });
  const nowSec = Math.floor(Date.now() / 1000);
  const newerEventFile = path.join(sessDir, "rollout-newer-event.jsonl");
  const olderEventTouchedLater = path.join(sessDir, "rollout-older-event.jsonl");
  fs.writeFileSync(
    newerEventFile,
    JSON.stringify({
      type: "event_msg",
      timestamp: new Date(Date.now() - 10_000).toISOString(),
      payload: {
        type: "token_count",
        rate_limits: {
          plan_type: "plus",
          primary: { used_percent: 82, window_minutes: 300, resets_at: nowSec - 60 },
          secondary: { used_percent: 25, window_minutes: 10080, resets_at: nowSec + 86400 },
        },
      },
    }) + "\n"
  );
  // Write older timestamp event AFTER newerEventFile so its mtime is newer
  await delay(30);
  fs.writeFileSync(
    olderEventTouchedLater,
    JSON.stringify({
      type: "event_msg",
      timestamp: new Date(Date.now() - 3_600_000).toISOString(),
      payload: {
        type: "token_count",
        rate_limits: {
          plan_type: "plus",
          primary: { used_percent: 90, window_minutes: 300, resets_at: nowSec + 3600 },
          secondary: { used_percent: 90, window_minutes: 10080, resets_at: nowSec + 86400 },
        },
      },
    }) + "\n"
  );

  // Seed a DB job with a benign codex_memories_write stderr line
  fs.mkdirSync(path.join(f.data, "jobs"), { recursive: true });
  const logPath = path.join(f.data, "jobs", "job_stderr.jsonl");
  fs.writeFileSync(
    logPath,
    "[STDERR] 2026-12-25T07:00:06.321349Z ERROR codex_memories_write::phase2: Phase 2 no changes\n" +
    "[STDERR] Warning: -c/--config for model_reasoning_effort is deprecated. Use --effort <LEVEL>.\n"
  );
  const b = await f.start("bridge");
  await b.call("codex_sessions");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path.join(f.data, "bridge.db"));
  const ts = new Date().toISOString();
  db.prepare("INSERT INTO threads (name, cwd, in_workspace, updated_at) VALUES (?, ?, 0, ?)").run("qtest", f.data, ts);
  db.prepare(
    "INSERT INTO jobs (job_id, thread, cwd, sandbox, status, prompt, reply, log_path, created_at, updated_at) VALUES (?, ?, ?, 'read-only', 'completed', 'hi', 'ok', ?, ?, ?)"
  ).run("job_stderr", "qtest", f.data, logPath, ts, ts);
  db.close();

  const v = await f.start("viewer");
  const snap = await v.call("codex_live_state", { thread: "qtest" });
  // Picked newerEventFile (7d=25% used => 75% rem), NOT olderEventTouchedLater (7d=90% used)
  assert.equal(snap.quota.secondary.remaining_percent, 75);
  assert.equal(snap.quota.secondary.reset_elapsed, false);
  // Primary bucket reset_at is in the past => auto-reset to 100% remaining
  assert.equal(snap.quota.primary.remaining_percent, 100);
  assert.equal(snap.quota.primary.reset_elapsed, true);
  // Benign stderr lines went to log_warnings, NOT log_errors or error timeline block
  const job = snap.jobs[0];
  assert.equal(job.log_errors.length, 0);
  assert.equal(job.log_warnings.length, 2);
  assert.equal(job.timeline.filter(ev => ev.kind === "error").length, 0);
});

test("Live app-server quota overrides stale rollout logs on refresh_quota", async t => {
  const f = fixture(t);
  const nowSec = Math.floor(Date.now() / 1000);
  const mockCli = path.join(f.dir, "mock-app-server.mjs");
  fs.writeFileSync(
    mockCli,
    `import readline from "node:readline";
if (process.argv[2] === "app-server") {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const m = JSON.parse(line);
    if (m.id === 1) process.stdout.write(JSON.stringify({ id: 1, result: { userAgent: "mock" } }) + "\\n");
    if (m.id === 2 && m.method === "account/rateLimits/read") {
      process.stdout.write(JSON.stringify({
        id: 2,
        result: {
          rateLimits: {
            planType: "plus",
            primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: ${nowSec + 18000} },
            secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: ${nowSec + 604800} },
          },
        },
      }) + "\\n");
    }
  });
} else {
  process.exit(0);
}
`
  );
  // Seed a stale rollout showing 87% used (old account)
  const sessDir = path.join(f.home, "sessions", "2026", "12", "25");
  fs.mkdirSync(sessDir, { recursive: true });
  fs.writeFileSync(
    path.join(sessDir, "rollout-old-acct.jsonl"),
    JSON.stringify({
      type: "event_msg",
      timestamp: new Date(Date.now() - 60_000).toISOString(),
      payload: {
        type: "token_count",
        rate_limits: {
          plan_type: "plus",
          primary: { used_percent: 87, window_minutes: 300, resets_at: nowSec + 3600 },
          secondary: { used_percent: 87, window_minutes: 10080, resets_at: nowSec + 86400 },
        },
      },
    }) + "\n"
  );

  f.env.CODEX_CLI_PATH = mockCli;
  const v = await f.start("viewer");
  const snap = await v.call("codex_live_state", { refresh_quota: true });
  assert.equal(snap.quota.source, "live");
  assert.equal(snap.quota.primary.remaining_percent, 100);
  assert.equal(snap.quota.secondary.remaining_percent, 100);
  assert.equal(snap.quota.plan_type, "plus");
});

test("Desktop-visible pre-session via app-server succeeds and falls back gracefully when unavailable", async t => {
  const f = fixture(t);
  const desktopUuid = "01999999-1111-7222-8333-444444444444";
  const rolloutPath = path.join(f.dir, "mock-desktop-rollout.jsonl");
  const mockCli = path.join(f.dir, "mock-desktop-cli.mjs");
  fs.writeFileSync(
    mockCli,
    `import readline from "node:readline";
import fs from "node:fs";
if (process.argv[2] === "app-server") {
  console.log("non-json startup banner should be ignored");
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const m = JSON.parse(line);
    if (m.id === 1) process.stdout.write(JSON.stringify({ id: 1, result: { userAgent: "mock" } }) + "\\n");
    if (m.method === "thread/start") {
      fs.writeFileSync(${JSON.stringify(rolloutPath)}, "");
      process.stdout.write(JSON.stringify({ id: m.id, result: { thread: { id: ${JSON.stringify(desktopUuid)}, source: "vscode", path: ${JSON.stringify(rolloutPath)} } } }) + "\\n");
    }
    if (m.method === "thread/name/set") {
      process.stdout.write(JSON.stringify({ id: m.id, result: {} }) + "\\n");
    }
  });
} else {
  process.stdin.resume();
  process.stdin.on("end", () => {
    console.log(JSON.stringify({ type: "thread.started", thread_id: ${JSON.stringify(desktopUuid)} }));
    console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(process.argv.slice(2)) } }));
    process.exit(0);
  });
}
`
  );
  f.env.CODEX_CLI_PATH = mockCli;
  const b = await f.start("bridge");
  const res = await b.call("codex_ask", { thread: "desk", prompt: "hello", in_workspace: false });
  assert.equal(res.status, "completed");
  assert.equal(res.visible_in_desktop, true);
  assert.equal(res.codex_thread_id, desktopUuid);
  const cliArgs = JSON.parse(res.reply);
  assert.deepEqual(cliArgs.slice(0, 2), ["exec", "resume"]);
  assert.ok(cliArgs.includes(desktopUuid));

  // Verify graceful fallback when app-server is disabled or unavailable
  f.env.CODEX_LIVE_DISABLE_DESKTOP_SESSION = "1";
  const b2 = await f.start("bridge");
  const res2 = await b2.call("codex_ask", { thread: "headless_fb", prompt: "hello", in_workspace: false });
  assert.equal(res2.status, "completed");
  assert.equal(res2.visible_in_desktop, false);
  const cliArgs2 = JSON.parse(res2.reply);
  assert.equal(cliArgs2[0], "exec");
  assert.notEqual(cliArgs2[1], "resume");
});
