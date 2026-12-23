// 顾问核心:把一次咨询转发给使用者自己配置的模型端点。
// 不读 env、不读文件、不落盘;端点与密钥全部由调用方注入,库内不保存任何凭据。
// 协议:anthropic(/v1/messages)、openai(/v1/chat/completions)、claude-code(真 CC 子进程),
//       aurya-chat(星枢项目;令牌刷新与落盘由 chat.mjs 负责)。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeHeaders } from "./util.mjs";
import { askChatAdvisor } from "./chat.mjs";

export { normalizeHeaders };

export const DEFAULT_MAX_TOKENS = 65536;
export const CC_TIMEOUT_MS = 300_000;

export const ADVISOR_SYSTEM =
  "你是资深技术顾问。调用方是另一个模型,看不到你的环境,只会依据你的文字决策。" +
  "先给结论,再给 2-4 条依据与最大风险;信息不足时列出假设和缺的事实,不要编造。" +
  "只提供意见,不要假装执行过任何操作。简洁,不寒暄。";

export const ADVISOR_TOOL = {
  name: "ask_advisor",
  title: "咨询顾问",
  description:
    "向强模型顾问咨询一次:架构取舍、根因判断、方案/风险评审、验收前复核。顾问看不到你的环境," +
    "question 须自带背景(目标、已知事实、卡点、想要的输出);只返回意见,不执行操作。" +
    "不要用于机械批量任务或可自行查证的事实。",
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string", description: "要顾问判断的问题,含目标与想要的输出形式" },
      context: { type: "string", description: "背景材料:已知事实、报错、关键代码片段(勿含密钥)" },
      max_tokens: { type: "integer", minimum: 1, description: "回复上限;不传则用协议必填的默认值 65536(与 aurya-ai-engine 一致),不额外设限" },
    },
    required: ["question"],
  },
};

/** 规范化并校验端点配置。 */
export function normalizeProfile(p = {}) {
  const baseUrl = String(p.baseUrl || "").trim().replace(/\/+$/, "").replace(/\/v1$/, "");
  const apiKey = String(p.apiKey || "").trim();
  const model = String(p.model || "").trim().replace(/\[[^\]]*\]$/, "");
  const protocol = ["anthropic", "openai", "claude-code", "aurya-chat"].includes(p.protocol)
    ? p.protocol
    : "anthropic";
  const ccMode = ["blind", "read"].includes(p.ccMode) ? p.ccMode : "blind";
  const system = p.system ? String(p.system) : ADVISOR_SYSTEM;
  if (protocol === "aurya-chat") {
    const chatBaseUrl = String(p.chatBaseUrl || "").trim().replace(/\/+$/, "");
    const chatRefreshToken = String(p.chatRefreshToken || "").trim();
    if (!/^https?:\/\//.test(chatBaseUrl)) throw new Error("chatBaseUrl 必须是 http(s) 地址");
    if (!chatRefreshToken) throw new Error("尚未登录星枢:请在配置页点击「登录星枢」");
    return { protocol, chatBaseUrl, chatRefreshToken, system };
  }
  if (!/^https?:\/\//.test(baseUrl)) throw new Error("baseUrl 必须是 http(s) 地址");
  if (!apiKey) throw new Error("缺少 apiKey");
  if (!model) throw new Error("缺少 model");
  const headers = normalizeHeaders(p.headers);
  const ccDir = p.ccDir ? String(p.ccDir).trim() : undefined;
  return { baseUrl, apiKey, model, protocol, system, headers, ccMode, ccDir };
}

/** 从上游 400 错误体里读它对输出上限的硬约束。只认输出侧措辞,避免把上下文超限当成输出上限。 */
export function outputCapFrom(text) {
  const patterns = [
    /supports at most\s+(\d+)\s+(?:completion|output)?\s*tokens/i,
    /maximum allowed number of output tokens[^\d]{0,40}(\d+)/i,
    />\s*(\d+),?\s*which is the maximum/i,
    /max(?:imum)?\s+(?:of\s+)?(\d+)\s+(?:completion|output)\s+tokens/i,
  ];
  for (const re of patterns) {
    const m = String(text || "").match(re);
    if (m && Number(m[1]) > 0) return Number(m[1]);
  }
  return null;
}

/** claude-code 协议的启动参数。Windows 下 claude 是 .cmd,必须经 shell;空参数用 "" 保留。 */
export function buildClaudeCodeInvocation(profile, { systemFile, addDir, platform = process.platform } = {}) {
  const mode = profile.ccMode === "read" ? "read" : "blind";
  const args = ["-p", "--model", profile.model];
  // blind: 只对话;read: 只读取证。旧版 full 和未知值一律退回只对话。
  if (mode === "blind") args.push("--tools", "");
  else if (mode === "read") args.push("--tools", "Read,Grep,Glob");
  // 取证模式:中性 cwd + --add-dir,能读项目文件但不加载项目的 CLAUDE.md
  if (mode !== "blind" && addDir) args.push("--add-dir", addDir);
  args.push(
    "--strict-mcp-config",
    "--output-format",
    "json",
    "--system-prompt-file",
    systemFile,
  );
  if (platform !== "win32") return { command: "claude", args, shell: false };
  // Windows 的 .cmd 包装器必须通过 shell，拒绝命令解释符和变量展开。
  if (args.some((arg) => /["&|<>^%!()\r\n]/.test(arg))) throw new Error("Windows 参数包含不支持的 shell 字符");
  const quote = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
  const parts = ["claude", ...args.map((a) => (a === "" ? '""' : /[\s"]/.test(a) ? quote(a) : a))];
  return { command: parts.join(" "), args: [], shell: true };
}

/** 子进程环境:剥掉父会话的 Claude/Anthropic 变量,写入本插件配置的端点与密钥。 */
export function claudeCodeEnv(profile, { configDir, env = process.env } = {}) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (/^(CLAUDECODE|CLAUDE_PID|CLAUDE_(CODE|HUD|EFFORT)|ORCA_CLAUDE)/.test(k)) continue;
    if (/^ANTHROPIC_/.test(k)) continue;
    out[k] = v;
  }
  out.ANTHROPIC_BASE_URL = profile.baseUrl;
  out.ANTHROPIC_AUTH_TOKEN = profile.apiKey;
  out.ANTHROPIC_API_KEY = "";
  out.CLAUDE_CONFIG_DIR = configDir;
  return out;
}

/**
 * 经真 Claude Code 子进程咨询一次。用于只放行 Claude Code 客户端的端点:
 * 由官方客户端发请求,插件只做转写,不伪造客户端身份。
 */
export async function askViaClaudeCode(profile, { question, context = "" }, { spawnImpl = spawn, timeoutMs = CC_TIMEOUT_MS, env = process.env } = {}) {
  const content = (context ? `<context>\n${context}\n</context>\n\n` : "") + question;
  const base = join(tmpdir(), "advisor-cc");
  const cwd = join(base, "cwd");
  const configDir = join(base, "config");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "advisor-cc-run-"));
  const systemFile = join(work, "system.txt");
  writeFileSync(systemFile, profile.system, "utf8");
  const inv = buildClaudeCodeInvocation(profile, {
    systemFile,
    addDir: profile.ccMode === "blind" ? undefined : profile.ccDir || process.cwd(),
  });
  const childEnv = claudeCodeEnv(profile, { configDir, env });
  try {
    return await new Promise((resolve, reject) => {
      const child = spawnImpl(inv.command, inv.args, {
        cwd,
        env: childEnv,
        shell: inv.shell,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      let out = "";
      let err = "";
      let done = false;
      const finish = (fn, v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        fn(v);
      };
      const timer = setTimeout(() => {
        child.kill?.();
        finish(reject, new Error(`CC 子进程超时(${Math.round(timeoutMs / 1000)}s)`));
      }, timeoutMs);
      child.on("error", (e) =>
        finish(reject, new Error(e.code === "ENOENT" ? "claude-code 模式需要本机安装 Claude Code CLI(claude)" : e.message)),
      );
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err = (err + d).slice(-800)));
      child.on("close", (code) => {
        if (code !== 0) return finish(reject, new Error(`CC 退出 ${code}: ${(err || out).slice(-300)}`));
        let j;
        try {
          j = JSON.parse(out);
        } catch {
          return finish(reject, new Error(`CC 输出不是 JSON: ${out.slice(0, 200)}`));
        }
        if (j.is_error) return finish(reject, new Error(`CC 返回错误: ${String(j.result || j.api_error_status || "unknown").slice(0, 300)}`));
        const u = j.usage || {};
        finish(resolve, {
          text: String(j.result ?? ""),
          model: profile.model,
          usage: { in: u.input_tokens ?? 0, out: u.output_tokens ?? 0 },
          truncated: false,
          maxTokens: null,
          downgraded: false,
        });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(content);
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * 咨询一次。
 * @returns {Promise<{text:string, model:string, usage:{in:number,out:number}, truncated:boolean, maxTokens:number|null, downgraded:boolean}>}
 */
export async function askAdvisor(
  profile,
  { question, context = "", max_tokens },
  opts = {},
) {
  const cfg = normalizeProfile(profile);
  const q = String(question || "").trim();
  if (!q) throw new Error("question 不能为空");
  if (cfg.protocol === "aurya-chat") return askChatAdvisor(cfg, { question: q, context }, opts);
  if (cfg.protocol === "claude-code") return askViaClaudeCode(cfg, { question: q, context }, opts);
  const { signal, fetchImpl = fetch, timeoutMs = 120_000 } = opts;
  const content = (context ? `<context>\n${context}\n</context>\n\n` : "") + q;
  const timeout = AbortSignal.timeout(timeoutMs);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  // Anthropic 协议必填 max_tokens,这是唯一的硬约束;调用方显式传了才用调用方的值
  const maxTokens = Number(max_tokens) > 0 ? Math.floor(Number(max_tokens)) : DEFAULT_MAX_TOKENS;

  const anthropic = cfg.protocol === "anthropic";
  const url = `${cfg.baseUrl}${anthropic ? "/v1/messages" : "/v1/chat/completions"}`;
  const headers = {
    ...(anthropic
      ? {
          "content-type": "application/json",
          "x-api-key": cfg.apiKey,
          authorization: `Bearer ${cfg.apiKey}`,
          "anthropic-version": "2023-06-01",
        }
      : { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` }),
    ...(cfg.headers || {}),
  };
  const bodyFor = (mt) =>
    anthropic
      ? { model: cfg.model, max_tokens: mt, system: cfg.system, messages: [{ role: "user", content }] }
      : {
          model: cfg.model,
          max_tokens: mt,
          messages: [
            { role: "system", content: cfg.system },
            { role: "user", content },
          ],
        };
  const post = async (body) => {
    const res = await fetchImpl(url, { method: "POST", signal: sig, headers, body: JSON.stringify(body) });
    return { res, raw: await res.text() };
  };

  let body = bodyFor(maxTokens);
  let { res, raw } = await post(body);
  // 默认不设限;只有上游按模型压低上限时才降级重试(与 aurya-ai-engine 同款做法),不预先替调用方设限。
  let downgraded = false;
  for (let i = 0; i < 2 && !res.ok && (res.status === 400 || res.status === 422); i++) {
    const cap = outputCapFrom(raw);
    const next = { ...body };
    const field = next.max_tokens != null ? "max_tokens" : next.max_completion_tokens != null ? "max_completion_tokens" : null;
    if (field && cap && cap < next[field]) {
      // 上游报出了自己的上限:按它的上限重试
      next[field] = cap;
    } else if (!anthropic && next.max_tokens && /max_completion_tokens|max_tokens|token/i.test(raw)) {
      // 新模型只认 max_completion_tokens:换名重试
      next.max_completion_tokens = next.max_tokens;
      delete next.max_tokens;
    } else if (!anthropic && next.max_completion_tokens && /max_completion_tokens|max_tokens|token/i.test(raw)) {
      // 换了名字仍被拒:按上游默认执行
      delete next.max_completion_tokens;
    } else {
      break;
    }
    downgraded = true;
    body = next;
    ({ res, raw } = await post(body));
  }
  // 错误信息只带状态与响应体片段,不回显请求头,避免泄露密钥。
  if (!res.ok) {
    let msg = `顾问端点返回 HTTP ${res.status}: ${raw.slice(0, 300)}`;
    if (res.status === 403 && /Claude Code client|permission_error/i.test(raw)) {
      msg += "\n该端点只允许 Claude Code 客户端,本插件不是;请换允许 API 客户端的端点,或向服务商开通。";
    }
    throw new Error(msg);
  }
  let j;
  try {
    j = JSON.parse(raw);
  } catch {
    throw new Error("顾问端点响应不是 JSON");
  }
  const text = anthropic
    ? (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("")
    : j.choices?.[0]?.message?.content || "";
  const u = j.usage || {};
  return {
    text,
    model: cfg.model,
    usage: { in: u.input_tokens ?? u.prompt_tokens ?? 0, out: u.output_tokens ?? u.completion_tokens ?? 0 },
    truncated: (j.stop_reason || j.choices?.[0]?.finish_reason) === (anthropic ? "max_tokens" : "length"),
    maxTokens: body.max_tokens ?? body.max_completion_tokens ?? null,
    downgraded,
  };
}
