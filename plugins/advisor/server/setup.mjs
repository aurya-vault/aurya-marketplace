// 本地配置页:只绑定 127.0.0.1;随机启动令牌 + Host 校验,防 DNS 重绑定与跨站请求。
// 页面是静态表单,密钥由使用者在页面里输入,不经过 AI 对话。
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, resolve } from "node:path";
import { askAdvisor, normalizeHeaders } from "./core.mjs";
import { getChatAccess, refreshChatAccess } from "./chat.mjs";
import { configPath, masked, readFileConfig, resolveProfile, saveConfig } from "./config.mjs";

const CHAT_OK = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>星枢登录成功</title>
<style>body{font:15px/1.7 system-ui,"Microsoft YaHei",sans-serif;max-width:560px;margin:64px auto;padding:0 20px;color:#1c2230}
.ok{color:#1a7f4b;font-size:20px;font-weight:600}p{color:#566}</style></head>
<body><div class="ok">星枢登录成功</div>
<p>令牌已保存到本机。可以关闭这个页面,回到顾问插件配置页点「刷新状态」。</p>
<script>setTimeout(()=>{try{window.close()}catch{}},1200)</script></body></html>`;

const PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>顾问插件配置</title>
<style>
body{font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif;max-width:680px;margin:36px auto;padding:0 18px;color:#1c2230;background:#fafbfc}
h1{font-size:20px;margin:0 0 4px}label{display:block;margin:14px 0 4px;font-size:13px;color:#566}
input,select,textarea{width:100%;padding:9px 10px;border:1px solid #bcc3d0;border-radius:8px;font:inherit;box-sizing:border-box;background:#fff}
textarea{resize:vertical;font-family:ui-monospace,Consolas,monospace;font-size:13px}
button{padding:9px 14px;border:1px solid #556;border-radius:8px;background:#fff;font:inherit;cursor:pointer;white-space:nowrap}
button.p{background:#4b3fd6;color:#fff;border-color:#4b3fd6}
button:disabled{opacity:.5;cursor:default}
.actions{margin-top:20px;display:flex;gap:8px}
#msg{margin-top:16px;white-space:pre-wrap;font-size:13px}
.ok{color:#1a7f4b}.err{color:#c62828}.h{font-size:12px;color:#788;margin-top:4px}
.inline{display:flex;gap:8px;align-items:center}.inline input{flex:1}
.row2{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:14px}
.row2 label{margin-top:0}
details{margin-top:18px;border:1px solid #dde1e8;border-radius:10px;padding:0 14px 10px;background:#fff}
summary{cursor:pointer;font-size:13px;color:#566;padding:10px 0}
#picker{position:fixed;inset:8% 16%;background:#fff;border:1px solid #c9cede;border-radius:14px;box-shadow:0 18px 50px rgba(20,30,60,.25);display:none;flex-direction:column;overflow:hidden}
#picker.show{display:flex}
.picker-head{display:flex;gap:10px;align-items:center;padding:12px 14px;border-bottom:1px solid #e6e9f0}
.picker-head code{flex:1;font-size:12px;color:#445;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pick-list{flex:1;overflow:auto;padding:8px;display:flex;flex-direction:column;gap:2px}
.pick-list button{text-align:left;border:0;background:transparent;padding:7px 10px;border-radius:6px}
.pick-list button:hover{background:#f0f2f8}
.picker-foot{display:flex;justify-content:flex-end;gap:8px;padding:12px 14px;border-top:1px solid #e6e9f0}
</style></head><body>
<h1>顾问插件配置</h1>
<p class="h">这些值只保存在你本机:<code id="path"></code>。不会上传,也不会出现在 AI 对话里。</p>

<label>协议</label>
<select id="protocol">
  <option value="anthropic">anthropic(/v1/messages)</option>
  <option value="openai">openai(/v1/chat/completions)</option>
  <option value="claude-code">claude-code(经本机 Claude Code 子进程)</option>
  <option value="aurya-chat">aurya-chat(星枢项目)</option>
</select>
<div class="h" id="protocolHint"></div>

<div id="apiBox">
<label>顾问端点(Base URL)</label>
<input id="baseUrl" placeholder="https://api.example.com">

<label>API 密钥</label>
<input id="apiKey" type="password" autocomplete="off" placeholder="留空则保持已保存的值">
<div class="h" id="keyHint"></div>

<div class="row2" id="ccRow">
  <div><label>工具范围(仅 claude-code)</label>
    <select id="ccMode">
      <option value="blind">blind(只对话,默认)</option>
      <option value="read">read(Read/Grep/Glob,只读取证)</option>
    </select>
  </div>
  <div><label>取证目录</label>
    <div class="inline"><input id="ccDir" placeholder="留空 = MCP 所在窗口目录"><button id="browse">浏览…</button></div>
  </div>
</div>
<div class="h" id="ccHint"></div>

<label>模型名</label>
<div class="inline"><input id="model" list="modelList" placeholder="claude-sonnet-5-5"><button id="getModels">获取模型列表</button></div>
<datalist id="modelList"></datalist>
<div class="h" id="modelHint"></div>

<details>
  <summary>高级选项</summary>
  <label>附加请求头(JSON)</label>
  <textarea id="headers" rows="3" placeholder='{"x-gateway":"..."}'></textarea>
  <div class="h">原样作为请求头发送;值明文保存在本机配置文件,密钥请放上面的字段。仅 anthropic/openai 生效。</div>
</details>
</div>

<div id="chatBox" style="display:none">
  <label>星枢地址</label>
  <input id="chatBaseUrl" placeholder="https://chat.aurya.cc">
  <div class="h">用极光账号登录一次;模型、提示词、工具都在星枢项目里配置,本机只保存一个可吊销的接入令牌。</div>
  <div class="actions"><button class="p" id="chatLogin">登录星枢</button><button id="chatStatus">刷新状态</button></div>
  <div class="h" id="chatStatusText"></div>
</div>

<div class="actions"><button class="p" id="save">保存</button><button id="test">保存并测试连接</button></div>
<div id="msg"></div>

<div id="picker">
  <div class="picker-head"><button id="up">↑ 上一级</button><code id="pickPath"></code></div>
  <div class="pick-list" id="pickList"></div>
  <div class="picker-foot"><button id="pickCancel">取消</button><button class="p" id="pickOk">选择此目录</button></div>
</div>

<script>
const T=new URLSearchParams(location.search).get("t")||"";
const $=id=>document.getElementById(id);
const call=(p,b)=>fetch(p,{method:b?"POST":"GET",headers:{"x-setup-token":T,"content-type":"application/json"},body:b?JSON.stringify(b):undefined}).then(async r=>({ok:r.ok,j:await r.json().catch(()=>({}))}));
const form=()=>({baseUrl:$("baseUrl").value,protocol:$("protocol").value,model:$("model").value,apiKey:$("apiKey").value,headers:$("headers").value,ccMode:$("ccMode").value,ccDir:$("ccDir").value,chatBaseUrl:$("chatBaseUrl").value});
const say=(t,c)=>{$("msg").textContent=t;$("msg").className=c||""};
let defaultDir="";
function toggleCC(){
  const cc=$("protocol").value==="claude-code";
  $("ccRow").style.display=cc?"grid":"none";
  $("ccHint").style.display=cc?"block":"none";
  $("ccHint").textContent=cc?("取证目录留空时使用 MCP 所在窗口目录"+(defaultDir?"(浏览起点:"+defaultDir+")":"")):"";
}
function toggleProtocol(){
  const chat=$("protocol").value==="aurya-chat";
  $("apiBox").style.display=chat?"none":"block";
  $("chatBox").style.display=chat?"block":"none";
  $("protocolHint").textContent=chat
    ?"用星枢的某个项目当顾问:模型、提示词、工具都在星枢里配。"
    :"";
  toggleCC();
}
$("protocol").onchange=toggleProtocol;
call("/api/config").then(({ok,j})=>{if(!ok)return say("令牌无效,请用启动时打印的完整地址打开","err");
defaultDir=j.defaultDir||"";
$("path").textContent=j.path;$("baseUrl").value=j.baseUrl||"";$("model").value=j.model||"";$("protocol").value=j.protocol||"anthropic";
$("keyHint").textContent=j.apiKeyHint||"";$("headers").value=j.headers||"";$("ccMode").value=j.ccMode==="read"?"read":"blind";$("ccDir").value=j.ccDir||"";
$("chatBaseUrl").value=j.chatBaseUrl||"https://chat.aurya.cc";
$("chatStatusText").textContent=j.chatLinked?"已登录星枢("+(j.chatRefreshHint||"")+")":"尚未登录星枢";
toggleProtocol();});
$("getModels").onclick=async()=>{
  const btn=$("getModels");btn.disabled=true;btn.textContent="获取中…";$("modelHint").textContent="";
  const r=await call("/api/models",{baseUrl:$("baseUrl").value,protocol:$("protocol").value,apiKey:$("apiKey").value,headers:$("headers").value});
  btn.disabled=false;btn.textContent="获取模型列表";
  if(!r.ok){$("modelHint").textContent="获取失败:"+(r.j.message||"未知错误");$("modelHint").className="h err";return;}
  const list=r.j.models||[];const dl=$("modelList");dl.innerHTML="";
  for(const m of list){const o=document.createElement("option");o.value=m;dl.appendChild(o);}
  $("modelHint").textContent="已获取 "+list.length+" 个模型,点模型名输入框选择";
  $("modelHint").className="h";
  if(!$("model").value&&list.length)$("model").value=list[0];
};
let pickCur="",pickParent=null;
async function loadDir(p){
  const r=await call("/api/dirs?path="+encodeURIComponent(p||""));
  if(!r.ok){$("modelHint").textContent="目录读取失败:"+(r.j.message||"");return;}
  pickCur=r.j.path;pickParent=r.j.parent;$("pickPath").textContent=pickCur;
  const box=$("pickList");box.innerHTML="";
  if(r.j.roots&&r.j.roots.length){
    for(const root of r.j.roots){const b=document.createElement("button");b.textContent="💽 "+root;b.onclick=()=>loadDir(root);box.appendChild(b);}
  }
  for(const d of r.j.dirs){const b=document.createElement("button");b.textContent="📁 "+d;b.onclick=()=>loadDir(pickCur+"/"+d);box.appendChild(b);}
  if(!r.j.dirs.length&&!(r.j.roots||[]).length){const d=document.createElement("div");d.className="h";d.textContent="(没有子目录)";box.appendChild(d);}
  $("up").disabled=!pickParent;
}
$("browse").onclick=()=>{$("picker").className="show";loadDir($("ccDir").value||"");};
$("up").onclick=()=>{if(pickParent)loadDir(pickParent);};
$("pickCancel").onclick=()=>{$("picker").className="";};
$("pickOk").onclick=()=>{$("ccDir").value=pickCur;$("picker").className="";};
$("chatLogin").onclick=async()=>{
  // 先同步开空白页,避免 await 之后浏览器把 window.open 当弹窗拦掉
  const w=window.open("","_blank");
  try{w&&(w.opener=null)}catch{}
  const r=await call("/api/chat/login",{chatBaseUrl:$("chatBaseUrl").value});
  if(!r.ok){try{w&&w.close()}catch{};return say(r.j.message||"发起登录失败","err");}
  if(w)w.location.href=r.j.url;else location.href=r.j.url;
  $("chatStatusText").textContent="已打开星枢授权页;登录并允许后回到这里点「刷新状态」。";
};
$("chatStatus").onclick=async()=>{
  $("chatStatusText").textContent="正在查询…";
  const r=await call("/api/chat/status",{});
  if(!r.ok){$("chatStatusText").textContent="查询失败:"+(r.j.message||"");return;}
  if(!r.j.linked){$("chatStatusText").textContent="尚未登录星枢";return;}
  const p=r.j.project?("项目:"+r.j.project.name):"账号默认";
  $("chatStatusText").textContent="已连接:"+(r.j.user?.displayName||r.j.user?.email||"")+" · "+p;
};
$("save").onclick=async()=>{const r=await call("/api/config",form());say(r.ok?"已保存。":(r.j.message||"保存失败"),r.ok?"ok":"err");if(r.ok){$("apiKey").value="";$("keyHint").textContent=r.j.apiKeyHint||"";$("chatStatusText").textContent=r.j.chatLinked?"已登录星枢("+(r.j.chatRefreshHint||"")+")":"尚未登录星枢"}};
$("test").onclick=async()=>{say("测试中…");const s=await call("/api/config",form());if(!s.ok)return say(s.j.message||"保存失败","err");$("apiKey").value="";$("keyHint").textContent=s.j.apiKeyHint||"";
const r=await call("/api/test",{});say(r.ok?("连接成功:"+r.j.model+"\\n"+r.j.text):("失败:"+(r.j.message||"")),r.ok?"ok":"err")};
</script></body></html>`;

const IGNORE_DIRS = new Set(["node_modules"]);

function listRoots() {
  if (process.platform !== "win32") return ["/"];
  const roots = [];
  for (const d of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
    if (existsSync(d + ":\\")) roots.push(d + ":\\");
  }
  return roots;
}

async function browse(path) {
  const abs = resolve(String(path || process.cwd()));
  const entries = await readdir(abs, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory() && !IGNORE_DIRS.has(e.name))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
  const parent = dirname(abs);
  const atRoot = parent === abs;
  return { path: abs, parent: atRoot ? null : parent, dirs, roots: atRoot ? listRoots() : [] };
}

async function fetchModels({ baseUrl, protocol, apiKey, headers }, env) {
  const base = String(baseUrl || "").trim().replace(/\/+$/, "").replace(/\/v1$/, "");
  if (!/^https?:\/\//.test(base)) throw new Error("端点必须是 http(s) 地址");
  const key = String(apiKey || readFileConfig(env).apiKey || "").trim();
  if (!key) throw new Error("缺少 API 密钥");
  const auth =
    protocol === "openai"
      ? { authorization: `Bearer ${key}` }
      : { "x-api-key": key, authorization: `Bearer ${key}`, "anthropic-version": "2023-06-01" };
  const extra = normalizeHeaders(headers) || {};
  const res = await fetch(`${base}/v1/models`, { headers: { ...auth, ...extra }, signal: AbortSignal.timeout(15_000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error("端点响应不是 JSON");
  }
  const arr = Array.isArray(j.data) ? j.data : Array.isArray(j.models) ? j.models : [];
  return [...new Set(arr.map((m) => (typeof m === "string" ? m : m && (m.id || m.name))).filter(Boolean).map(String))];
}

export function startSetup({ port = 0, env = process.env, log = (m) => process.stderr.write(m + "\n") } = {}) {
  const token = randomBytes(18).toString("hex");
  // 星枢登录中间态:state → PKCE verifier / 地址 / 时间;10 分钟过期
  const pendingChat = new Map();
  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = "application/json") => {
      res.writeHead(code, { "content-type": type + "; charset=utf-8", "cache-control": "no-store" });
      res.end(type === "application/json" ? JSON.stringify(body) : body);
    };
    // Host 必须是回环地址:挡 DNS 重绑定
    const host = String(req.headers.host || "").replace(/:\d+$/, "");
    if (host !== "127.0.0.1" && host !== "localhost") return send(403, { message: "forbidden" });
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/") return send(200, PAGE, "text/html");

    // 星枢 OAuth 回调:浏览器回跳,不带 x-setup-token,只认一次性 state
    if (req.method === "GET" && url.pathname === "/callback") {
      const state = url.searchParams.get("state") || "";
      const code = url.searchParams.get("code") || "";
      const p = pendingChat.get(state);
      pendingChat.delete(state);
      if (!p || Date.now() - p.at > 10 * 60 * 1000) {
        return send(400, { message: "登录状态已过期,请回配置页重新发起" });
      }
      if (url.searchParams.get("error")) {
        return send(400, { message: `登录被拒绝:${url.searchParams.get("error_description") || url.searchParams.get("error")}` });
      }
      if (!code) return send(400, { message: "回调缺少授权码" });
      try {
        const r = await fetch(`${p.chatBaseUrl}/v1/oauth/token`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            grant_type: "authorization_code",
            client_id: "aurya-advisor",
            code,
            redirect_uri: p.redirectUri,
            code_verifier: p.verifier,
          }),
          signal: AbortSignal.timeout(15_000),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.refresh_token) {
          return send(400, { message: `换票失败:${j.error_description || j.message || `HTTP ${r.status}`}` });
        }
        saveConfig(
          { protocol: "aurya-chat", chatBaseUrl: p.chatBaseUrl, chatRefreshToken: j.refresh_token },
          env,
        );
        return send(200, CHAT_OK, "text/html");
      } catch (e) {
        return send(400, { message: `登录失败:${e.message}` });
      }
    }

    // API 一律要令牌;写操作还要同源
    if (req.headers["x-setup-token"] !== token) return send(401, { message: "令牌无效" });
    if (req.method === "POST") {
      const origin = req.headers.origin;
      if (origin && origin !== `http://${req.headers.host}`) return send(403, { message: "跨站请求被拒绝" });
    }
    try {
      if (req.method === "GET" && url.pathname === "/api/config") {
        return send(200, { ...masked(readFileConfig(env)), path: configPath(env), defaultDir: process.cwd() });
      }
      if (req.method === "GET" && url.pathname === "/api/dirs") {
        try {
          return send(200, await browse(url.searchParams.get("path")));
        } catch (e) {
          return send(400, { message: e.message });
        }
      }
      let body = "";
      for await (const c of req) {
        body += c;
        if (body.length > 20_000) return send(413, { message: "请求过大" });
      }
      const data = body ? JSON.parse(body) : {};
      if (url.pathname === "/api/config") {
        const next = saveConfig(data, env);
        return send(200, masked(next));
      }
      if (url.pathname === "/api/chat/login") {
        const chatBaseUrl = String(data.chatBaseUrl || "").trim().replace(/\/+$/, "");
        if (!/^https?:\/\//.test(chatBaseUrl)) {
          return send(400, { message: "星枢地址必须是 http(s) 地址" });
        }
        const verifier = randomBytes(32).toString("base64url");
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        const state = randomBytes(16).toString("hex");
        const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
        pendingChat.set(state, { verifier, chatBaseUrl, redirectUri, at: Date.now() });
        for (const [k, v] of pendingChat) {
          if (Date.now() - v.at > 10 * 60 * 1000) pendingChat.delete(k);
        }
        const u = new URL(`${chatBaseUrl}/oauth/authorize`);
        u.searchParams.set("response_type", "code");
        u.searchParams.set("client_id", "aurya-advisor");
        u.searchParams.set("redirect_uri", redirectUri);
        u.searchParams.set("code_challenge", challenge);
        u.searchParams.set("code_challenge_method", "S256");
        u.searchParams.set("scope", "advisor:invoke");
        u.searchParams.set("state", state);
        u.searchParams.set("device_name", hostname());
        return send(200, { url: u.toString() });
      }
      if (url.pathname === "/api/chat/status") {
        const profile = resolveProfile(env);
        if (!profile.chatRefreshToken) return send(200, { linked: false });
        const base = String(profile.chatBaseUrl || "").replace(/\/+$/, "");
        try {
          let access = await getChatAccess(profile, { env });
          let r = await fetch(`${base}/v1/advisor/me`, {
            headers: { authorization: `Bearer ${access}` },
            signal: AbortSignal.timeout(15_000),
          });
          if (r.status === 401) {
            access = await refreshChatAccess(profile, { env, force: true });
            r = await fetch(`${base}/v1/advisor/me`, {
              headers: { authorization: `Bearer ${access}` },
              signal: AbortSignal.timeout(15_000),
            });
          }
          const j = await r.json().catch(() => ({}));
          if (!r.ok) return send(400, { message: j.message || `HTTP ${r.status}` });
          return send(200, { linked: true, user: j.user, project: j.project, scope: j.scope });
        } catch (e) {
          return send(400, { message: e.message });
        }
      }
      if (url.pathname === "/api/models") {
        try {
          return send(200, { models: await fetchModels(data, env) });
        } catch (e) {
          return send(400, { message: e.message });
        }
      }
      if (url.pathname === "/api/test") {
        const r = await askAdvisor(resolveProfile(env), { question: "只回复:连接正常", max_tokens: 200 });
        return send(200, { model: r.model, text: r.text.slice(0, 200) });
      }
      return send(404, { message: "not found" });
    } catch (e) {
      return send(400, { message: e.message });
    }
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const addr = `http://127.0.0.1:${server.address().port}/?t=${token}`;
      log(`配置页已启动(仅本机可访问):\n${addr}\n按 Ctrl+C 结束。`);
      resolve({ server, url: addr, token });
    });
  });
}
