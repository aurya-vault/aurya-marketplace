// 星枢接入链接:只起本机回调,不显示本地配置页。
// AI 运行 `advisor.mjs --link`,把打印的 CHAT_URL 发给使用者;
// 使用者在 chat 页面新建/选择项目并允许后,这里换票、保存配置、退出。
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { saveConfig } from "./config.mjs";

const HTML_OK = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>星枢接入完成</title>
<style>body{font:15px/1.7 system-ui,"Microsoft YaHei",sans-serif;max-width:560px;margin:64px auto;padding:0 20px;color:#1c2230}
.ok{color:#1a7f4b;font-size:20px;font-weight:600}p{color:#566}</style></head>
<body><div class="ok">星枢接入完成</div><p>可以关闭这个页面,回到 AI 工具继续。</p></body></html>`;

const HTML_FAIL = (msg) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>星枢接入失败</title>
<style>body{font:15px/1.7 system-ui,"Microsoft YaHei",sans-serif;max-width:560px;margin:64px auto;padding:0 20px;color:#1c2230}
.err{color:#c62828;font-size:20px;font-weight:600}p{color:#566}</style></head>
<body><div class="err">星枢接入失败</div><p>${String(msg).replace(/[<>&]/g, "")}</p><p>回到 AI 工具重新发起即可。</p></body></html>`;

/**
 * @returns {{url:string, redirectUri:string, done:Promise<{refreshToken:string}>, close:()=>void}}
 */
export async function startChatLink({ chatBaseUrl = "https://chat.aurya.cc", env = process.env, log = (m) => console.log(m), timeoutMs = 15 * 60 * 1000 } = {}) {
  const base = String(chatBaseUrl || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) throw new Error("星枢地址必须是 http(s) 地址");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(16).toString("hex");
  let settle;
  const done = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  let closed = false;
  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = "text/html") => {
      res.writeHead(code, { "content-type": type + "; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
    };
    const host = String(req.headers.host || "").replace(/:\d+$/, "");
    if (host !== "127.0.0.1" && host !== "localhost") return send(403, "forbidden", "text/plain");
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method !== "GET" || url.pathname !== "/callback") {
      return send(200, "正在等待星枢授权…");
    }
    const gotState = url.searchParams.get("state") || "";
    if (gotState !== state) return send(400, HTML_FAIL("state 不匹配"));
    if (url.searchParams.get("error")) {
      const msg = url.searchParams.get("error_description") || url.searchParams.get("error");
      send(400, HTML_FAIL(msg));
      settle.reject(new Error(`授权被拒绝:${msg}`));
      return;
    }
    const code = url.searchParams.get("code") || "";
    if (!code) {
      send(400, HTML_FAIL("回调缺少授权码"));
      settle.reject(new Error("回调缺少授权码"));
      return;
    }
    try {
      const r = await fetch(`${base}/v1/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          grant_type: "authorization_code",
          client_id: "aurya-advisor",
          code,
          redirect_uri: redirectUri(),
          code_verifier: verifier,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.refresh_token) {
        const msg = j.error_description || j.message || `HTTP ${r.status}`;
        send(400, HTML_FAIL(`换票失败:${msg}`));
        settle.reject(new Error(`换票失败:${msg}`));
        return;
      }
      saveConfig(
        { protocol: "aurya-chat", chatBaseUrl: base, chatRefreshToken: j.refresh_token },
        env,
      );
      send(200, HTML_OK);
      settle.resolve({ refreshToken: j.refresh_token });
      setTimeout(() => server.close(), 300);
    } catch (e) {
      send(400, HTML_FAIL(e.message));
      settle.reject(new Error(e.message));
    }
  });
  const redirectUri = () => `http://127.0.0.1:${server.address().port}/callback`;
  const timer = setTimeout(() => {
    try {
      server.close();
    } catch {
      /* noop */
    }
    settle.reject(new Error("等待授权超时(15 分钟)"));
  }, timeoutMs);
  timer.unref?.();

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const u = new URL(`${base}/oauth/authorize`);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", "aurya-advisor");
  u.searchParams.set("redirect_uri", redirectUri());
  u.searchParams.set("code_challenge", challenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("scope", "advisor:invoke");
  u.searchParams.set("state", state);
  u.searchParams.set("device_name", hostname());

  return {
    url: u.toString(),
    redirectUri: redirectUri(),
    done: done.finally(() => {
      clearTimeout(timer);
      if (!closed) {
        closed = true;
        try {
          server.close();
        } catch {
          /* noop */
        }
      }
    }),
    close: () => {
      clearTimeout(timer);
      if (!closed) {
        closed = true;
        try {
          server.close();
        } catch {
          /* noop */
        }
      }
    },
  };
}
