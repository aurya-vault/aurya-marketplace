// 星枢顾问传输:本地插件只持有 chat 签发的 refresh token,不持有任何上游模型密钥。
// 首次登录在配置页完成(浏览器 + 极光);之后静默刷新 access,调用 /v1/advisor。
//
// 同机可能有多个 Claude 会话(MCP 进程),它们共用一份配置。刷新令牌是轮换的,
// 所以三个地方必须协作,否则会拿着过期 refresh 互相踩:
//   1. 进程内缓存只按 base 记 access(不按 refresh 记,否则别人换了票本进程就每次都刷);
//   2. 共享会话文件 advisor-session.json 记最新 access,新进程直接复用,不起刷新;
//   3. 刷新本身用跨进程文件锁串行,锁内重读配置,别人刚刷过就直接用结果。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configPath, readFileConfig, saveConfig, writeJsonAtomic } from "./config.mjs";
import { acquireFileLock } from "./lock.mjs";

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
let cache = { base: "", access: "", expiresAt: 0 };

export function resetChatCache() {
  cache = { base: "", access: "", expiresAt: 0 };
}

function chatBase(profile) {
  const base = String(profile.chatBaseUrl || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) throw new Error("星枢地址必须是 http(s) 地址");
  return base;
}

function sessionPath(env) {
  return join(dirname(configPath(env)), "advisor-session.json");
}

/** 共享 access(别的会话刷新的结果);过期前 60 秒就不算可用。 */
function readSession(base, env) {
  try {
    const s = JSON.parse(readFileSync(sessionPath(env), "utf8"));
    if (s.base !== base || !s.access) return null;
    if (!(Date.now() < Number(s.expiresAt) - 60_000)) return null;
    return s;
  } catch {
    return null;
  }
}

function writeSession(base, access, expiresAt, env) {
  try {
    writeJsonAtomic(sessionPath(env), { base, access, expiresAt });
  } catch {
    /* 会话缓存只是加速,写不进不影响正确性 */
  }
}

/** 锁内重读:配置(或环境变量)里的最新 refresh token。 */
function latestRefreshToken(profile, env) {
  if (env.ADVISOR_CHAT_REFRESH_TOKEN) return String(env.ADVISOR_CHAT_REFRESH_TOKEN).trim();
  const fromFile = readFileConfig(env).chatRefreshToken;
  return String(fromFile || profile.chatRefreshToken || "").trim();
}

async function readJson(res) {
  const text = await res.text();
  try {
    return { json: JSON.parse(text), text };
  } catch {
    return { json: null, text };
  }
}

/** 真正换票:调用 /v1/oauth/token;轮换后的 refresh 写回本机配置和共享会话。 */
async function doRefresh(profile, base, refresh, { fetchImpl = fetch, env = process.env, timeoutMs = 30_000, persist = true } = {}) {
  if (!refresh) throw new Error("尚未登录星枢:请在配置页点击「登录星枢」");
  const res = await fetchImpl(`${base}/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      client_id: "aurya-advisor",
      refresh_token: refresh,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const { json, text } = await readJson(res);
  if (!res.ok || !json?.access_token) {
    const msg = json?.error_description || json?.message || text.slice(0, 200);
    throw new Error(`星枢令牌刷新失败 HTTP ${res.status}: ${msg}`);
  }
  const expiresAt = Date.now() + (Number(json.expires_in) || 900) * 1000;
  if (json.refresh_token) {
    profile.chatRefreshToken = json.refresh_token;
    if (persist) saveConfig({ chatRefreshToken: json.refresh_token }, env);
  }
  cache = { base, access: json.access_token, expiresAt };
  if (persist) writeSession(base, json.access_token, expiresAt, env);
  return json.access_token;
}

/**
 * 刷新 access(跨进程串行)。
 * force=true 用于 access 被服务端拒绝(401):只有锁内确认没人换过票才真去刷新。
 */
export async function refreshChatAccess(profile, opts = {}) {
  const { persist = true, env = process.env, force = false } = opts;
  const base = chatBase(profile);
  if (!persist) {
    return doRefresh(profile, base, String(profile.chatRefreshToken || "").trim(), opts);
  }
  const release = await acquireFileLock(`${sessionPath(env)}.lock`);
  try {
    const token = latestRefreshToken(profile, env);
    const shared = readSession(base, env);
    // 别的会话已经换过票(token 与本次入口看到的不同)就直接复用,不再轮换
    if (shared && (!force || token !== String(profile.chatRefreshToken || "").trim())) {
      profile.chatRefreshToken = token || profile.chatRefreshToken;
      cache = { base, access: shared.access, expiresAt: Number(shared.expiresAt) };
      return shared.access;
    }
    return await doRefresh(profile, base, token, opts);
  } finally {
    release();
  }
}

export async function getChatAccess(profile, opts = {}) {
  const base = chatBase(profile);
  if (!opts.force && cache.base === base && cache.access && Date.now() < cache.expiresAt - 60_000) {
    return cache.access;
  }
  if (!opts.force && opts.persist !== false) {
    const shared = readSession(base, opts.env || process.env);
    if (shared) {
      cache = { base, access: shared.access, expiresAt: Number(shared.expiresAt) };
      return shared.access;
    }
  }
  return refreshChatAccess(profile, opts);
}

async function callAdvisor(profile, access, { question, context = "" }, { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = {}) {
  const base = chatBase(profile);
  const timeout = AbortSignal.timeout(timeoutMs);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const res = await fetchImpl(`${base}/v1/advisor`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      // 长回答可能几分钟:要 SSE,服务端会持续写保活帧,反代不会按 read timeout 掐断。
      accept: "text/event-stream",
      authorization: `Bearer ${access}`,
    },
    body: JSON.stringify({ question, context }),
    signal: sig,
  });
  // 旧服务端不认识 Accept,仍回 JSON;只有真的是 SSE 才去读流。
  const type = String(res.headers?.get?.("content-type") || "");
  if (res.ok && type.includes("text/event-stream")) return { res, streamed: true };
  const { json, text } = await readJson(res);
  return { res, json, text };
}

/** 读 SSE:注释帧(keepalive)忽略;等到 result 或 error 帧;流提前结束按失败处理。 */
async function readSseResult(res) {
  const reader = res.body?.getReader?.();
  if (!reader) throw new Error("星枢顾问响应不可读");
  const decoder = new TextDecoder();
  let buf = "";
  let result = null;
  let failure = null;
  const handle = (block) => {
    if (!block || block.startsWith(":")) return;
    let event = "message";
    const data = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (!data.length) return;
    const raw = data.join("\n");
    if (event === "result") {
      try {
        result = JSON.parse(raw);
      } catch {
        failure = { status: 502, message: "结果帧不是合法 JSON" };
      }
    } else if (event === "error") {
      try {
        failure = JSON.parse(raw);
      } catch {
        failure = { status: 500, message: raw.slice(0, 300) };
      }
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    // 统一按 LF 切帧:帧分隔可能是 \n\n 或 \r\n\r\n,分块边界也可能把 \r\n 劈开
    buf = (buf + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      handle(buf.slice(0, i));
      buf = buf.slice(i + 2);
    }
  }
  buf += decoder.decode();
  if (buf.trim()) handle(buf);
  if (failure) {
    throw new Error(`星枢顾问返回 HTTP ${failure.status || 500}: ${failure.message || "未知错误"}`);
  }
  if (!result || typeof result.text !== "string") {
    throw new Error("星枢顾问连接中断:没有收到结果");
  }
  return result;
}

function shapeResult(json, base) {
  return {
    text: json.text,
    model: String(json.model || ""),
    usage: json.usage || {},
    truncated: Boolean(json.truncated),
    maxTokens: null,
    downgraded: false,
    project: json.project || null,
    notices: Array.isArray(json.notices) ? json.notices : [],
    base,
  };
}

/** 调一次星枢顾问;401 时强制刷新令牌再重试一次。 */
export async function askChatAdvisor(profile, args, opts = {}) {
  const base = chatBase(profile);
  let access = await getChatAccess(profile, opts);
  let r = await callAdvisor(profile, access, args, opts);
  if (r.res.status === 401) {
    access = await refreshChatAccess(profile, { ...opts, force: true });
    r = await callAdvisor(profile, access, args, opts);
  }
  if (!r.res.ok) {
    const msg = r.json?.message || r.text?.slice(0, 300) || "无响应";
    throw new Error(`星枢顾问返回 HTTP ${r.res.status}: ${msg}`);
  }
  if (r.streamed) return shapeResult(await readSseResult(r.res), base);
  if (!r.json || typeof r.json.text !== "string") {
    throw new Error("星枢顾问响应不是 JSON");
  }
  return shapeResult(r.json, base);
}
