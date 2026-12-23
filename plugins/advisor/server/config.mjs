// 本机配置文件:端点/密钥/模型只存在使用者自己的机器上,不放插件目录(更新不覆盖,git 带不走)。
// 优先级:环境变量 > 配置文件。
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { normalizeHeaders } from "./util.mjs";

export function configPath(env = process.env) {
  if (env.ADVISOR_CONFIG) return env.ADVISOR_CONFIG;
  const base = env.APPDATA || env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "advisor", "advisor.json");
}

const FIELDS = [
  "baseUrl",
  "apiKey",
  "model",
  "protocol",
  "system",
  "headers",
  "ccMode",
  "ccDir",
  "chatBaseUrl",
  "chatRefreshToken",
];

export function readFileConfig(env = process.env) {
  try {
    return JSON.parse(readFileSync(configPath(env), "utf8"));
  } catch {
    return {};
  }
}

/** 环境变量覆盖文件;返回 askAdvisor 用的 profile。 */
export function resolveProfile(env = process.env) {
  const f = readFileConfig(env);
  return {
    baseUrl: env.ADVISOR_BASE_URL || f.baseUrl,
    apiKey: env.ADVISOR_API_KEY || f.apiKey,
    model: env.ADVISOR_MODEL || f.model,
    protocol: env.ADVISOR_PROTOCOL || f.protocol,
    system: env.ADVISOR_SYSTEM || f.system,
    headers: env.ADVISOR_HEADERS || f.headers,
    ccMode: env.ADVISOR_CC_MODE || f.ccMode,
    ccDir: env.ADVISOR_CC_DIR || f.ccDir,
    chatBaseUrl: env.ADVISOR_CHAT_BASE_URL || f.chatBaseUrl || "https://chat.aurya.cc",
    chatRefreshToken: env.ADVISOR_CHAT_REFRESH_TOKEN || f.chatRefreshToken,
  };
}

/** 原子写 JSON:先写同目录临时文件再 rename,别的进程不会读到半截文件。 */
export function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  try {
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* 清理失败不掩盖原始错误 */
    }
    throw err;
  }
  try {
    chmodSync(file, 0o600);
  } catch {
    /* Windows 等不支持时忽略 */
  }
}

/** 写入;apiKey 为空串表示"保持原值"。仅本人可读(POSIX 0600,Windows 依赖用户目录 ACL)。 */
export function saveConfig(patch, env = process.env) {
  const cur = readFileConfig(env);
  const next = { ...cur };
  for (const k of FIELDS) {
    if (patch[k] === undefined) continue;
    if (k === "apiKey" && patch[k] === "") continue;
    if (k === "chatRefreshToken" && patch[k] === "") continue;
    if (k === "headers") {
      if (patch[k] === "") delete next.headers;
      else {
        const h = normalizeHeaders(patch[k]);
        if (h) next.headers = h;
        else delete next.headers;
      }
      continue;
    }
    next[k] = String(patch[k]).trim();
  }
  const p = configPath(env);
  writeJsonAtomic(p, next);
  return next;
}

/** 给页面显示:密钥只露末四位;headers 以 JSON 文本返回,便于编辑。 */
export function masked(cfg) {
  const k = cfg.apiKey || "";
  const rt = cfg.chatRefreshToken || "";
  return {
    ...cfg,
    apiKey: undefined,
    apiKeyHint: k ? `已保存(…${k.slice(-4)})` : "",
    chatRefreshToken: undefined,
    chatLinked: Boolean(rt),
    chatRefreshHint: rt ? `已登录(…${rt.slice(-4)})` : "",
    headers: cfg.headers ? JSON.stringify(cfg.headers, null, 2) : "",
  };
}
